// Headless editor playback, Web Audio chain, OffscreenCanvas drag cache, and export controller.
// Lives outside React so 60fps preview rendering and text dragging never trigger unnecessary re-renders.
import { CanvasSink } from 'mediabunny';
import { drawFrame, drawTexts, FORMATS } from './draw';
import {
  decodeAudio,
  decodeOnly,
  freshEdit,
  inputFor,
  loadArt,
  loadVideo,
  outLength,
} from './editorHelpers';
import { renderReel, type ExportOptions } from './exportReel';
import { token } from '../lib/theme';
import { nearestBeat, toFrame } from './timeSnap';
import { sanitizeLine, trackPlayhead } from './follow';
import { findKey, loudest, soundChain, type SoundChain } from './sound';
import { activeSegments, nextSegmentJump } from './timeline';
import { ipc } from '../lib/ipc';
import { ensureFontLoaded } from '../lib/googleFonts';
import { clamp } from '../lib/format';
import { useEditorStore, type OpenedMedia } from '../store/useEditorStore';
import { useUiStore } from '../store/useUiStore';
import { useCaptureStore } from '../store/useCaptureStore';
import type { EditState, TextLayer } from '../types/project';

interface AudioDeck {
  ac: AudioContext;
  fade: GainNode;
  chain: SoundChain;
  voice: GainNode;
  talking: AudioBufferSourceNode | null;
}

class PlaybackController {
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private deck: AudioDeck | null = null;
  private rafId = 0;
  private saveTimer = 0;
  private bgCache: OffscreenCanvas | null = null;
  private dragRaf = 0;
  private pendingDragFrame: { idx: number; draft: TextLayer } | null = null;
  private onPaintCallbacks = new Set<() => void>();
  private waveCanvas: HTMLCanvasElement | null = null;
  private thumbCanvas: HTMLCanvasElement | null = null;
  private openSeq = 0;
  private exportAbort: AbortController | null = null;
  private shuttleRate = 1;
  private reverseRaf = 0;
  private reverseLastTs = 0;
  private playBoundedToTrim = true;

  attachCanvas(canvas: HTMLCanvasElement | null) {
    this.canvas = canvas;
    this.ctx = canvas ? canvas.getContext('2d') : null;
    if (canvas) {
      this.syncCanvasSize();
      this.paint();
    }
  }

  attachWaveCanvas(canvas: HTMLCanvasElement | null) {
    this.waveCanvas = canvas;
    if (canvas) this.drawWaveSlice(0, useEditorStore.getState().media?.duration || 1);
  }

  attachThumbCanvas(canvas: HTMLCanvasElement | null) {
    this.thumbCanvas = canvas;
    if (canvas) void this.drawThumbnails();
  }

  subscribePaint(fn: () => void): () => void {
    this.onPaintCallbacks.add(fn);
    return () => this.onPaintCallbacks.delete(fn);
  }

  private emitPaint() {
    for (const fn of this.onPaintCallbacks) fn();
  }

  getCanvas(): HTMLCanvasElement | null {
    return this.canvas;
  }

  syncCanvasSize() {
    const edit = useEditorStore.getState().edit;
    if (!this.canvas || !edit) return;
    const [w, h] = FORMATS[edit.format];
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  private startLoop() {
    if (this.rafId) return;
    const tick = () => {
      const { media, edit } = useEditorStore.getState();
      if (media && edit && !media.video.paused) {
        const t = media.video.currentTime;
        if (this.playBoundedToTrim && edit.segments && edit.segments.length > 1) {
          const jumpTo = nextSegmentJump(edit.segments, t);
          if (jumpTo !== null) {
            this.seek(jumpTo);
            void media.video.play();
            this.paint();
            this.rafId = requestAnimationFrame(tick);
            return;
          }
        }
        const limit = this.playBoundedToTrim ? edit.end : media.duration;
        if (t >= limit || media.video.ended) {
          if (useUiStore.getState().prefs.loop) {
            this.seek(this.playBoundedToTrim ? edit.start : 0);
            void media.video.play();
          } else {
            media.video.pause();
            media.own?.video.pause();
            this.seek(limit);
            useEditorStore.getState().setPlaying(false);
          }
        }
        this.paint();
      }
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private stopReverse() {
    if (this.reverseRaf) {
      cancelAnimationFrame(this.reverseRaf);
      this.reverseRaf = 0;
    }
    this.reverseLastTs = 0;
  }

  stopShuttle() {
    this.stopReverse();
    this.shuttleRate = 1;
    const { media, edit } = useEditorStore.getState();
    if (media && edit) {
      media.video.playbackRate = edit.speed;
    }
    useEditorStore.getState().setShuttleRate(1);
  }

  /** DaVinci Resolve-style J / K / L shuttle playback (-4x, -2x, -1x, 0, 1x, 2x, 4x). */
  shuttle(dir: -1 | 0 | 1) {
    const { media, edit, busy } = useEditorStore.getState();
    if (!media || !edit || busy) return;

    if (dir === 0) {
      this.stopShuttle();
      media.video.pause();
      media.own?.video.pause();
      useEditorStore.getState().setPlaying(false);
      this.paint();
      return;
    }

    if (dir === 1) {
      this.stopReverse();
      const next =
        media.video.paused || this.shuttleRate < 0
          ? 1
          : this.shuttleRate === 1
            ? 2
            : this.shuttleRate === 2
              ? 4
              : 4;
      this.shuttleRate = next;
      useEditorStore.getState().setShuttleRate(next);
      const t = media.video.currentTime;
      if (t >= media.duration - 0.05) {
        this.seek(0);
        this.playBoundedToTrim = false;
      } else {
        this.playBoundedToTrim = t >= edit.start - 0.02 && t < edit.end - 0.05;
      }
      media.video.playbackRate = Math.min(8, edit.speed * next);
      void this.deck?.ac.resume();
      void media.video.play();
      void media.own?.video.play();
      useEditorStore.getState().setPlaying(true);
      this.paint();
      return;
    }

    // Reverse shuttle (J): step backward smoothly via rAF since HTMLVideoElement disallows negative rate.
    media.video.pause();
    media.own?.video.pause();
    const next =
      this.shuttleRate > 0 || !this.reverseRaf
        ? -1
        : this.shuttleRate === -1
          ? -2
          : -4;
    this.shuttleRate = next;
    useEditorStore.getState().setShuttleRate(next);
    useEditorStore.getState().setPlaying(true);
    const startT = media.video.currentTime;
    const minT = startT >= edit.start - 0.02 && startT <= edit.end + 0.02 ? edit.start : 0;
    this.reverseLastTs = performance.now();
    if (!this.reverseRaf) {
      const step = (ts: number) => {
        const st = useEditorStore.getState();
        if (!st.media || !st.edit || this.shuttleRate >= 0) {
          this.stopReverse();
          return;
        }
        const dt = Math.min(0.1, (ts - this.reverseLastTs) / 1000);
        this.reverseLastTs = ts;
        const targetT = st.media.video.currentTime + this.shuttleRate * st.edit.speed * dt;
        if (targetT <= minT) {
          this.seek(minT);
          this.shuttle(0);
          return;
        }
        this.seek(targetT);
        this.reverseRaf = requestAnimationFrame(step);
      };
      this.reverseRaf = requestAnimationFrame(step);
    }
  }

  private stopLoop() {
    this.stopReverse();
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
  }

  private connectSound(video: HTMLVideoElement) {
    void this.deck?.ac.close();
    const ac = new AudioContext({ sampleRate: 48000 });
    const fade = ac.createGain();
    fade.connect(ac.destination);
    const chain = soundChain(ac, ac.createMediaElementSource(video), fade);
    const voice = ac.createGain();
    voice.connect(chain.out);
    this.deck = { ac, fade, chain, voice, talking: null };
  }

  private speak = () => {
    const d = this.deck;
    const { media, edit } = useEditorStore.getState();
    if (!d) return;
    try {
      d.talking?.stop();
    } catch {
      /* not started */
    }
    d.talking = null;
    if (!media?.voice || !edit || media.video.paused || media.video.seeking) return;
    const s = d.ac.createBufferSource();
    s.buffer = media.voice;
    s.playbackRate.value = edit.speed;
    s.connect(d.voice);
    s.start(0, media.video.currentTime);
    d.talking = s;
  };

  applySound() {
    const { media, edit } = useEditorStore.getState();
    if (!media || !edit || !this.deck) return;
    const muted = useUiStore.getState().prefs.mute;
    for (const v of [media.video, media.own?.video]) {
      if (v) {
        v.preservesPitch = false;
        v.playbackRate = v === media.video ? edit.speed * (this.shuttleRate > 0 ? this.shuttleRate : 1) : 1;
      }
    }
    this.deck.chain.set(edit, media.audio.peak, Boolean(media.voice));
    this.deck.voice.gain.value = muted ? 0 : edit.voice;
    if (this.deck.talking && this.deck.talking.playbackRate.value !== edit.speed) {
      this.speak();
    }
  }

  applyMute() {
    const { media, edit } = useEditorStore.getState();
    const muted = useUiStore.getState().prefs.mute;
    if (this.deck) {
      this.deck.voice.gain.value = muted ? 0 : (edit?.voice ?? 1);
    }
    if (media && edit) this.paint();
  }

  async openEditor(id: string, stopStream: () => void) {
    const seq = ++this.openSeq;
    stopStream();

    // Enter Edit mode immediately with skeleton shimmer so the UI never feels stalled.
    useEditorStore.getState().setLoading(true);
    useUiStore.getState().setStatus('');
    useUiStore.getState().setView('editor', 'Opening…');
    void ipc('overlay-show', false);
    void ipc('editor-mode', true);

    try {
      const { project, clip, sound, voice } = await ipc('reel-open', id);
      if (seq !== this.openSeq) return;

      const bytes = clip.buffer.slice(clip.byteOffset, clip.byteOffset + clip.byteLength) as ArrayBuffer;
      const blob = new Blob([bytes], { type: 'video/mp4' });
      const url = URL.createObjectURL(blob);

      const [{ buffer, audio }, video, talk] = await Promise.all([
        decodeAudio(
          sound ? (sound.buffer.slice(sound.byteOffset, sound.byteOffset + sound.byteLength) as ArrayBuffer) : bytes,
        ),
        loadVideo(url, false),
        voice
          ? decodeOnly(voice.buffer.slice(voice.byteOffset, voice.byteOffset + voice.byteLength) as ArrayBuffer)
          : Promise.resolve(null),
      ]);
      if (seq !== this.openSeq) {
        URL.revokeObjectURL(url);
        return;
      }

      const edit: EditState = { ...freshEdit(project.duration), ...(project.edit as Partial<EditState> | undefined) };
      // Reels edited before 3.0 have no handle font saved: they were drawn like this.
      if (project.edit && 'brand' in project.edit && !('brandFont' in project.edit)) {
        edit.brandFont = 'Segoe UI';
        edit.brandOpacity = 0.88;
      }
      if (edit.bg === 'own') edit.bg = 'screen';
      if (!edit.bpm) edit.bpm = audio.bpm;
      if (Array.isArray(edit.line) && edit.line.length > 0) {
        edit.line = sanitizeLine(edit.line);
      }

      // Yield briefly before heavy chroma key scan so skeleton shimmer paints smoothly.
      if (!edit.key) {
        await new Promise((r) => setTimeout(r, 0));
        if (seq !== this.openSeq) {
          URL.revokeObjectURL(url);
          return;
        }
        edit.key = findKey(audio.samples, audio.rate);
      }

      const art = await loadArt(edit.art);
      if (seq !== this.openSeq) {
        URL.revokeObjectURL(url);
        art?.close();
        return;
      }
      const strip = project.strip ? { ...project.strip, cuts: project.cuts ?? undefined } : null;

      const media: OpenedMedia = {
        id,
        created: project.created,
        duration: project.duration,
        audio,
        buffer,
        video,
        blob,
        url,
        own: null,
        art,
        strip,
        cuts: project.cuts ?? null,
        voice: talk,
        findingLine: false,
      };

      const title = new Date(project.created).toLocaleString([], {
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      });
      useEditorStore.getState().open(media, edit);
      useUiStore.getState().setView('editor', title);
      this.connectSound(video);
      video.onseeked = () => {
        this.paint();
        this.speak();
      };
      video.onplaying = video.onpause = video.onseeking = video.onwaiting = () => {
        useEditorStore.getState().setPlaying(!video.paused);
        this.speak();
      };

      requestAnimationFrame(() => {
        if (seq !== this.openSeq) return;
        this.syncCanvasSize();
        this.applySound();
        this.seek(edit.start);
        this.startLoop();
        void this.drawThumbnails();
      });

      if (strip && edit.follow && !edit.line) void this.findLine();
      void this.loadFonts(edit).then(() => this.paint());
    } catch (e) {
      if (seq !== this.openSeq) return;
      useEditorStore.getState().setLoading(false);
      useUiStore.getState().setView('capture', 'DawReel');
      await ipc('editor-mode', false);
      const prefs = useUiStore.getState().prefs;
      await ipc('overlay-show', !prefs.full && prefs.showFrame);
      throw e;
    }
  }

  private async loadFonts(edit: EditState) {
    const fonts = new Set([edit.brandFont, ...edit.texts.map((t) => t.font)].filter((f): f is string => Boolean(f)));
    await Promise.all([...fonts].map((f) => ensureFontLoaded(f)));
  }

  async closeEditor(restartCapture: () => Promise<void>, refreshReels: () => Promise<void>) {
    this.openSeq++;
    const { media, loading, busy } = useEditorStore.getState();
    if ((!media && !loading) || busy) return;
    this.stopLoop();
    this.shuttleRate = 1;
    if (media) {
      media.video.pause();
      media.own?.video.pause();
      void this.deck?.ac.close();
      this.deck = null;
      await this.saveEditNow();
      URL.revokeObjectURL(media.url);
      if (media.own) URL.revokeObjectURL(media.own.url);
      media.art?.close();
    }
    this.bgCache = null;
    useEditorStore.getState().close();
    useUiStore.getState().setView('capture', 'DawReel');
    await ipc('editor-mode', false);
    const prefs = useUiStore.getState().prefs;
    if (!prefs.alwaysOnTop) await ipc('win-top', false);
    await ipc('overlay-show', !prefs.full && prefs.showFrame);
    await refreshReels();
    await restartCapture();
  }

  async findLine() {
    const { media, edit, busy } = useEditorStore.getState();
    if (!media || !edit || media.findingLine) return;
    const targetId = media.id;
    useEditorStore.getState().setMediaPatch({ findingLine: true });
    try {
      const track = await inputFor(media.blob).getPrimaryVideoTrack();
      if (!track) throw new Error('No video track found.');
      const line = await trackPlayhead(track, media.duration, (p) => {
        if (useEditorStore.getState().media?.id === targetId && !busy) {
          useUiStore.getState().setStatus(`Finding the playhead ${Math.round(p * 100)}%`);
        }
      });
      if (useEditorStore.getState().media?.id !== targetId) return;
      useEditorStore.getState().patchEdit({ line });
      useUiStore.getState().setStatus('');
      this.scheduleSave();
    } catch (e) {
      if (useEditorStore.getState().media?.id !== targetId) return;
      useEditorStore.getState().patchEdit({ follow: false });
      useUiStore.getState().setStatus((e as Error).message);
      this.scheduleSave();
    } finally {
      if (useEditorStore.getState().media?.id === targetId) {
        useEditorStore.getState().setMediaPatch({ findingLine: false });
      }
    }
  }

  scheduleSave() {
    window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => {
      void this.saveEditNow();
    }, 400);
    this.paint();
  }

  saveEditNow(): Promise<unknown> {
    window.clearTimeout(this.saveTimer);
    const { media, edit } = useEditorStore.getState();
    if (!media || !edit) return Promise.resolve(null);
    return ipc('reel-save-edit', media.id, edit);
  }

  seek(t: number) {
    const { media, edit } = useEditorStore.getState();
    if (!media || !edit) return;
    const clamped = clamp(t, 0, media.duration);
    // A hair past the start of the frame: exactly on the edge, the player may still show the frame before.
    media.video.currentTime = Math.min(clamped + 0.0005, media.duration);
    if (media.own) {
      media.own.video.currentTime =
        (Math.max(0, clamped - edit.start) / edit.speed) % Math.max(0.1, media.own.video.duration || 1);
    }
    useEditorStore.getState().setCurrentTime(clamped);
    this.paint();
  }

  togglePlay() {
    const { media, edit, busy } = useEditorStore.getState();
    if (!media || !edit || busy) return;
    if (this.reverseRaf) {
      this.shuttle(0);
      return;
    }
    if (media.video.paused) {
      this.stopShuttle();
      const t = media.video.currentTime;
      if (t >= media.duration - 0.05) {
        this.seek(0);
        this.playBoundedToTrim = false;
      } else {
        this.playBoundedToTrim = t >= edit.start - 0.02 && t < edit.end - 0.05;
      }
      void this.deck?.ac.resume();
      void media.video.play();
      void media.own?.video.play();
      useEditorStore.getState().setPlaying(true);
    } else {
      this.stopShuttle();
      media.video.pause();
      media.own?.video.pause();
      useEditorStore.getState().setPlaying(false);
    }
    this.paint();
  }

  stepFrame(delta: -1 | 1, frames = 1) {
    const { media, edit, busy } = useEditorStore.getState();
    if (!media || !edit || busy) return;
    this.stopShuttle();
    media.video.pause();
    media.own?.video.pause();
    useEditorStore.getState().setPlaying(false);
    const fps = edit.fps || 60;
    const frame = Math.floor(media.video.currentTime * fps + 0.02);
    this.seek(clamp((frame + delta * frames) / fps, 0, media.duration));
  }

  setEdge(which: 'start' | 'end', rawT: number, exact = false, recordHistory = false) {
    const { media, edit } = useEditorStore.getState();
    if (!media || !edit) return;
    const fps = edit.fps || 60;
    const t = exact ? rawT : edit.snap && edit.bpm ? nearestBeat(rawT, edit.bpm, edit.phase) : toFrame(rawT, fps);
    const min = Math.min(0.5, media.duration);
    if (which === 'start') {
      const start = clamp(t, 0, edit.end - min);
      const segs = edit.segments && edit.segments.length > 0 ? edit.segments : null;
      const nextSegs = segs
        ? segs.map((s, i) => (i === 0 ? { ...s, start: Math.min(start, s.end - 0.1) } : s))
        : undefined;
      useEditorStore.getState().patchEdit({ start, segments: nextSegs }, recordHistory);
      this.seek(start);
    } else {
      const end = clamp(t, edit.start + min, media.duration);
      const segs = edit.segments && edit.segments.length > 0 ? edit.segments : null;
      const nextSegs = segs
        ? segs.map((s, i) => (i === segs.length - 1 ? { ...s, end: Math.max(end, s.start + 0.1) } : s))
        : undefined;
      useEditorStore.getState().patchEdit({ end, segments: nextSegs }, recordHistory);
      this.seek(Math.max(edit.start, end - 1 / fps));
    }
    this.scheduleSave();
  }

  setWindow(start: number, end: number, recordHistory = false) {
    const { media, edit } = useEditorStore.getState();
    if (!media || !edit) return;
    const clampedStart = clamp(start, 0, media.duration);
    const clampedEnd = clamp(end, clampedStart + 0.1, media.duration);
    const delta = clampedStart - edit.start;
    const sameLen = Math.abs((clampedEnd - clampedStart) - (edit.end - edit.start)) < 0.02;
    const segs =
      sameLen && edit.segments && edit.segments.length > 1
        ? activeSegments(edit).map((s) => ({
            start: clamp(s.start + delta, 0, media.duration),
            end: clamp(s.end + delta, 0, media.duration),
          }))
        : undefined;
    useEditorStore
      .getState()
      .patchEdit({ start: clampedStart, end: clampedEnd, segments: segs }, recordHistory);
    if (media.video.currentTime < clampedStart || media.video.currentTime > clampedEnd) {
      this.seek(clampedStart);
    }
    this.scheduleSave();
  }

  setFade(
    which: 'fadeIn' | 'fadeOut' | 'videoFadeIn' | 'videoFadeOut',
    seconds: number,
    recordHistory = false,
  ) {
    const { edit } = useEditorStore.getState();
    if (!edit) return;
    const maxFade = Math.max(0, outLength(edit));
    const val = clamp(Math.round(seconds * 100) / 100, 0, maxFade);
    useEditorStore.getState().patchEdit({ [which]: val }, recordHistory);
    if (which === 'fadeIn' || which === 'fadeOut') this.applySound();
    this.scheduleSave();
  }

  pickBest(seconds: number) {
    const { media, edit } = useEditorStore.getState();
    if (!media || !edit) return;
    const len = Math.min(seconds * edit.speed, media.duration);
    let start = loudest(media.audio.full, len);
    if (edit.bpm) {
      const beat = 60 / edit.bpm;
      const s = media.audio.phase + Math.round((start - media.audio.phase) / beat) * beat;
      if (s >= 0 && s + len <= media.duration) start = s;
    }
    start = clamp(start, 0, media.duration - len);
    useEditorStore.getState().patchEdit({ start, end: start + len, segments: undefined }, true);
    this.seek(start);
    this.scheduleSave();
  }

  paint() {
    const { media, edit, editingTextIdx } = useEditorStore.getState();
    if (!media || !edit || !this.canvas || !this.ctx) return;
    this.syncCanvasSize();
    const t = media.video.currentTime;
    const own = edit.bg === 'own' && media.own;
    const src = own ? own.video : media.video;
    drawFrame(this.ctx, {
      picture: src,
      pw: src.videoWidth,
      ph: src.videoHeight,
      audio: media.audio,
      edit,
      art: media.art,
      strip: media.strip,
      t,
      hideTextIndex: editingTextIdx,
      staticText: media.video.paused,
    });
    const insideTrim = t >= edit.start && t <= edit.end;
    const now = (t - edit.start) / edit.speed;
    const left = (edit.end - t) / edit.speed;
    const muted = useUiStore.getState().prefs.mute;
    if (this.deck) {
      this.deck.fade.gain.value = muted
        ? 0
        : insideTrim
          ? clamp(Math.min(edit.fadeIn ? now / edit.fadeIn : 1, edit.fadeOut ? left / edit.fadeOut : 1), 0, 1)
          : 1;
    }
    useEditorStore.getState().setCurrentTime(t);
    this.emitPaint();
  }

  captureBgCache() {
    const { media, edit } = useEditorStore.getState();
    if (!media || !edit || !this.canvas) return;
    const w = this.canvas.width;
    const h = this.canvas.height;
    if (!this.bgCache || this.bgCache.width !== w || this.bgCache.height !== h) {
      this.bgCache = new OffscreenCanvas(w, h);
    }
    const bctx = this.bgCache.getContext('2d');
    if (!bctx) return;
    const own = edit.bg === 'own' && media.own;
    const src = own ? own.video : media.video;
    drawFrame(bctx, {
      picture: src,
      pw: src.videoWidth,
      ph: src.videoHeight,
      audio: media.audio,
      edit,
      art: media.art,
      strip: media.strip,
      t: media.video.currentTime,
      baseOnly: true,
    });
  }

  scheduleDragFrame(idx: number, draft: TextLayer) {
    this.pendingDragFrame = { idx, draft };
    if (this.dragRaf) return;
    this.dragRaf = requestAnimationFrame(() => {
      this.dragRaf = 0;
      const pending = this.pendingDragFrame;
      this.pendingDragFrame = null;
      const { media, edit, editingTextIdx } = useEditorStore.getState();
      if (!pending || !media || !edit || !this.ctx) return;
      if (this.bgCache) {
        this.ctx.drawImage(this.bgCache, 0, 0);
      } else {
        this.paint();
        return;
      }
      const tempEdit: EditState = {
        ...edit,
        texts: edit.texts.map((item, i) => (i === pending.idx ? pending.draft : item)),
      };
      drawTexts(this.ctx, tempEdit, media.video.currentTime, editingTextIdx, true);
    });
  }

  clearDragCache() {
    if (this.dragRaf) {
      cancelAnimationFrame(this.dragRaf);
      this.dragRaf = 0;
    }
    this.pendingDragFrame = null;
    this.bgCache = null;
  }

  /**
   * Renders the visible [tStart, tEnd] waveform slice at exact CSS/DPR pixel resolution
   * so the waveform stays razor-sharp at every timeline zoom level.
   */
  drawWaveSlice(tStart: number, tEnd: number) {
    const { media } = useEditorStore.getState();
    const c = this.waveCanvas;
    if (!media || !c) return;
    const rect = c.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.max(1, Math.round(rect.width * dpr));
    const targetH = Math.max(1, Math.round(rect.height * dpr));
    if (c.width !== targetW || c.height !== targetH) {
      c.width = targetW;
      c.height = targetH;
    }
    const x = c.getContext('2d');
    if (!x) return;

    const stripH = Math.round(targetH * 0.44);
    const waveH = targetH - stripH;
    const waveMid = stripH + waveH / 2;
    const waveAmp = waveH * 0.44;
    x.clearRect(0, 0, targetW, targetH);

    // Subtle center baseline in the waveform band
    const wave = token('--wave');
    x.fillStyle = wave;
    x.globalAlpha = 0.25;
    x.fillRect(0, Math.round(waveMid), targetW, Math.max(1, Math.round(dpr * 0.75)));

    const { samples, rate } = media.audio;
    const totalSamples = samples.length;
    const span = Math.max(1e-4, tEnd - tStart);
    const samplesPerPx = (span * rate) / targetW;

    x.globalAlpha = 1;
    for (let i = 0; i < targetW; i++) {
      const s0 = Math.max(0, Math.floor((tStart + (i / targetW) * span) * rate));
      const s1 = Math.min(totalSamples, Math.max(s0 + 1, Math.floor(s0 + samplesPerPx)));
      if (s0 >= totalSamples) break;
      let peak = 0;
      const stride = s1 - s0 > 512 ? Math.ceil((s1 - s0) / 512) : 1;
      for (let j = s0; j < s1; j += stride) {
        const a = Math.abs(samples[j] || 0);
        if (a > peak) peak = a;
      }
      const h = Math.max(1, peak * waveAmp * 2);
      x.fillRect(i, waveMid - h / 2, 1, h);
    }

    // Scene cut markers
    x.fillStyle = token('--warn');
    const cutW = Math.max(2, Math.round(2 * dpr));
    for (const q of media.cuts?.slice(1) ?? []) {
      if (q.t < tStart || q.t > tEnd) continue;
      const cx = Math.round(((q.t - tStart) / span) * targetW - cutW / 2);
      x.fillRect(cx, stripH, cutW, waveH);
    }
  }

  /**
   * Decodes and paints async progressive video thumbnails along the top strip.
   */
  async drawThumbnails() {
    const { media } = useEditorStore.getState();
    const c = this.thumbCanvas;
    if (!media || !c) return;
    const targetId = media.id;
    const x = c.getContext('2d');
    if (!x) return;
    x.clearRect(0, 0, c.width, c.height);
    x.fillStyle = 'rgba(255,255,255,0.03)';
    x.fillRect(0, 0, c.width, c.height);

    try {
      const track = await inputFor(media.blob).getPrimaryVideoTrack();
      if (!track || useEditorStore.getState().media?.id !== targetId || this.thumbCanvas !== c) return;
      const vidW = (await track.getDisplayWidth().catch(() => 0)) || 16;
      const vidH = (await track.getDisplayHeight().catch(() => 0)) || 9;
      const aspect = clamp(vidW / Math.max(1, vidH), 0.4, 2.5);
      const tileW = Math.max(28, Math.round(c.height * aspect));
      const n = Math.max(1, Math.ceil(c.width / tileW));
      const drawW = c.width / n;
      const times = Array.from({ length: n }, (_, i) => ((i + 0.5) / n) * media.duration);
      const sink = new CanvasSink(track, {
        width: Math.max(16, Math.round(drawW)),
        height: c.height,
        fit: 'cover',
      });
      let i = 0;
      for await (const f of sink.canvasesAtTimestamps(times)) {
        if (useEditorStore.getState().media?.id !== targetId || this.thumbCanvas !== c) return;
        if (f) {
          x.drawImage(f.canvas, Math.floor(i * drawW), 0, Math.ceil(drawW) + 1, c.height);
          x.fillStyle = 'rgba(0,0,0,0.4)';
          x.fillRect(Math.floor(i * drawW), c.height - 1, Math.ceil(drawW) + 1, 1);
        }
        i++;
      }
    } catch {
      // Leave waveform unaffected if thumbnail decoding fails.
    }
  }

  async pickOwnVideo(file: File) {
    const { media } = useEditorStore.getState();
    if (!media) return;
    const url = URL.createObjectURL(file);
    try {
      const track = await inputFor(file).getPrimaryVideoTrack();
      if (!track || !(await track.canDecode())) throw new Error('This video format is not supported.');
      const video = await loadVideo(url, true);
      video.loop = true;
      video.onseeked = () => this.paint();
      if (media.own) {
        media.own.video.pause();
        URL.revokeObjectURL(media.own.url);
      }
      useEditorStore.getState().setMediaPatch({ own: { file, url, video } });
      useEditorStore.getState().patchEdit({ bg: 'own' }, true);
      if (!media.video.paused) void video.play();
      useUiStore.getState().setStatus('');
      this.seek(media.video.currentTime);
      this.scheduleSave();
    } catch (e) {
      URL.revokeObjectURL(url);
      useUiStore.getState().setStatus((e as Error).message);
    }
  }

  async pickCoverArt(file: File) {
    const { media } = useEditorStore.getState();
    if (!media) return;
    try {
      const bmp = await createImageBitmap(file);
      const k = Math.min(1, 900 / Math.max(bmp.width, bmp.height));
      const c = document.createElement('canvas');
      c.width = Math.round(bmp.width * k);
      c.height = Math.round(bmp.height * k);
      c.getContext('2d')?.drawImage(bmp, 0, 0, c.width, c.height);
      bmp.close();
      const dataUrl = c.toDataURL('image/jpeg', 0.9);
      const art = await loadArt(dataUrl);
      media.art?.close();
      useEditorStore.getState().setMediaPatch({ art });
      useEditorStore.getState().patchEdit({ art: dataUrl }, true);
      this.scheduleSave();
    } catch {
      useUiStore.getState().setStatus('That image could not be opened.');
    }
  }

  removeCoverArt() {
    const { media } = useEditorStore.getState();
    if (!media) return;
    media.art?.close();
    useEditorStore.getState().setMediaPatch({ art: null });
    useEditorStore.getState().patchEdit({ art: null }, true);
    this.scheduleSave();
  }

  async saveCover() {
    const { media, busy } = useEditorStore.getState();
    if (!media || busy || !this.canvas) return;
    this.paint();
    const blob = await new Promise<Blob | null>((ok) => this.canvas?.toBlob(ok, 'image/png'));
    if (!blob) throw new Error('Could not capture frame.');
    const path = await ipc('reel-cover', media.id, await blob.arrayBuffer());
    useUiStore.getState().setStatus(`Cover saved to ${path}`);
  }

  cancelExport() {
    this.exportAbort?.abort();
  }

  async exportReel(options?: Partial<ExportOptions>) {
    const { media, edit, busy } = useEditorStore.getState();
    if (!media || !edit || busy) return;
    if (media.strip && edit.follow && !edit.line) {
      const msg = 'Still finding the playhead. Try again in a moment.';
      useEditorStore.getState().setExportError(msg);
      useUiStore.getState().setStatus(msg);
      return;
    }
    const ctrl = new AbortController();
    this.exportAbort = ctrl;
    useEditorStore.getState().setBusy(true);
    useEditorStore.getState().setExportPct(0);
    useEditorStore.getState().setExportEtaSec(null);
    useEditorStore.getState().setExportResult(null);
    useEditorStore.getState().setExportError('');
    media.video.pause();
    media.own?.video.pause();
    useEditorStore.getState().setPlaying(false);
    this.paint();

    const startedAt = performance.now();
    let smoothedRate = 0;

    try {
      await this.saveEditNow();
      await this.loadFonts(edit); // or the reel would show a stand-in font
      await ipc('set-export-dir', options?.saveDir || null);
      if (options?.saveCoverToo && this.canvas) {
        const coverBlob = await new Promise<Blob | null>((ok) => this.canvas?.toBlob(ok, 'image/png'));
        if (coverBlob) {
          await ipc('reel-cover', media.id, await coverBlob.arrayBuffer());
        }
      }
      const bytes = await renderReel(
        {
          blob: media.blob,
          own: media.own?.file ?? null,
          buffer: media.buffer,
          audio: media.audio,
          edit,
          art: media.art,
          strip: media.strip,
          voice: media.voice,
          options,
          signal: ctrl.signal,
        },
        (p) => {
          const pct = Math.min(99, Math.round(p * 100));
          useEditorStore.getState().setExportPct(pct);
          const elapsedSec = (performance.now() - startedAt) / 1000;
          if (p >= 0.025 && elapsedSec >= 0.35) {
            const instRate = p / elapsedSec;
            smoothedRate = smoothedRate ? smoothedRate * 0.72 + instRate * 0.28 : instRate;
            const remaining = Math.max(0, (1 - p) / smoothedRate);
            useEditorStore.getState().setExportEtaSec(Math.ceil(remaining));
          }
        },
      );
      const file = await ipc('reel-export', media.id, bytes);
      useEditorStore.getState().setExportPct(100);
      useEditorStore.getState().setExportEtaSec(0);
      useEditorStore.getState().setExportResult({ file, id: media.id });
      useUiStore.getState().setStatus(`Saved to ${file}`, { showId: media.id, phoneId: media.id });
    } catch (e) {
      const err = e as Error;
      if (err.name === 'AbortError' || ctrl.signal.aborted) {
        useEditorStore.getState().setExportError('');
        useUiStore.getState().setStatus('Export cancelled.');
      } else {
        const msg = err.message || 'Unknown error.';
        useEditorStore.getState().setExportError(msg);
        useUiStore.getState().setStatus(`Export failed: ${msg}`);
      }
    } finally {
      this.exportAbort = null;
      useEditorStore.getState().setBusy(false);
      useEditorStore.getState().setExportPct(null);
      useEditorStore.getState().setExportEtaSec(null);
      useCaptureStore.getState();
    }
  }

  getOutLength(): number {
    const edit = useEditorStore.getState().edit;
    return edit ? outLength(edit) : 0;
  }
}

export const playback = new PlaybackController();
