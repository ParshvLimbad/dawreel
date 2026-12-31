// Headless capture controller: live preview painting, recording state machine,
// pause/resume/undo part, instant replay rolling buffer, and saving takes.
import { clipDuration, inputFor, thumbnail } from './editorHelpers';
import { joinParts } from './parts';
import { playback } from './playback';
import { ipc, native } from '../lib/ipc';
import { clamp, clock } from '../lib/format';
import { useCaptureStore } from '../store/useCaptureStore';
import { useUiStore } from '../store/useUiStore';
import type { DawNativeJob } from '../types/daw';

const MAX_SECONDS = 180;
const MAX_SCREEN = 3 * 3600;
const REPLAY_SECONDS = 30;

interface RecPart {
  from: number;
  to: number | null;
  x: number;
  gone?: boolean;
}

interface ActiveRec {
  job: DawNativeJob;
  full: boolean;
  base: number;
  at: number;
  paused: boolean;
  parts: RecPart[];
}

interface ReplaySession {
  jobs: DawNativeJob[];
  timer: number;
}

class CaptureController {
  private liveCanvas: HTMLCanvasElement | null = null;
  private pollTimer = 0;
  private starting = false;
  private lastSound = 0;
  private lastVoice = 0;
  private activeRec: ActiveRec | null = null;
  private replay: ReplaySession | null = null;
  private lastSaid = '';
  private settleTimer = 0;

  attachLiveCanvas(canvas: HTMLCanvasElement | null) {
    this.liveCanvas = canvas;
  }

  startPolling() {
    if (this.pollTimer) return;
    this.pollTimer = window.setInterval(() => this.tick(), 60);
  }

  stopPolling() {
    if (this.pollTimer) {
      window.clearInterval(this.pollTimer);
      this.pollTimer = 0;
    }
  }

  private recorded(): number {
    const r = this.activeRec;
    if (!r) return 0;
    return r.base + (r.paused ? 0 : (performance.now() - r.at) / 1000);
  }

  private keptTime(): number {
    const r = this.activeRec;
    if (!r) return 0;
    return (
      this.recorded() -
      r.parts.reduce((s, p) => s + (p.gone && p.to != null ? p.to - p.from : 0), 0)
    );
  }

  syncOverlay(count = 0) {
    const r = this.activeRec;
    const on = Boolean(r);
    const paused = Boolean(r?.paused);
    const elapsed = on ? this.keptTime() : 0;
    const canUndo = Boolean(paused && !r?.full && r?.parts.some((p) => !p.gone));
    useCaptureStore.getState().setRec({
      on,
      paused,
      count,
      elapsed,
      canUndo,
      full: Boolean(r?.full),
    });
    const payload = {
      on,
      paused,
      count,
      time: on ? clock(elapsed) : '',
      undo: canUndo,
    };
    const key = JSON.stringify(payload);
    if (key !== this.lastSaid) {
      this.lastSaid = key;
      void ipc('recording', payload);
    }
  }

  private tick() {
    const cap = useCaptureStore.getState();
    if (!cap.live || !this.liveCanvas) return;
    const { sound, mic } = native.paint(this.liveCanvas);
    if (native.error) {
      const why = native.error;
      this.activeRec = null;
      this.closeStream();
      this.syncOverlay();
      cap.setHear(`Screen capture ended: ${why} Press Record to restart it.`, 'bad');
      return;
    }
    const soundPct = Math.round(clamp((sound + 50) * 2, 0, 100));
    const micPct = Math.round(clamp((mic + 50) * 2, 0, 100));
    cap.setLevels(soundPct, micPct);

    const now = performance.now();
    if (sound > -60) this.lastSound = now;
    if (mic > -45) this.lastVoice = now;
    const hasMic = Boolean(useUiStore.getState().prefs.mic);
    const hearing = Boolean(this.lastSound && now - this.lastSound < 2000);
    const text = hearing
      ? `Hearing your DAW${hasMic && this.lastVoice && now - this.lastVoice < 2000 ? ' and you' : ''}`
      : 'No sound yet. Press play in your DAW.';
    const kind = hearing ? 'ok' : '';
    if (cap.hearText !== text || cap.hearKind !== kind) {
      cap.setHear(text, kind);
    }

    if (this.activeRec) {
      this.syncOverlay();
      if (!this.activeRec.paused && this.recorded() >= (this.activeRec.full ? MAX_SCREEN : MAX_SECONDS)) {
        void this.stopRecording();
      }
    }
  }

  openStream = async () => {
    const cap = useCaptureStore.getState();
    const ui = useUiStore.getState();
    if (cap.live || this.starting) return;
    this.starting = true;
    try {
      const open = (mic: string | null) => native.open({ mic, full: ui.prefs.full });
      let info: Record<string, unknown>;
      try {
        info = await open(ui.prefs.mic || null);
      } catch (e) {
        if (!ui.prefs.mic) throw e;
        ui.setNote({ text: `${(e as Error).message ?? e}` });
        ui.setPref('mic', '');
        info = await open(null);
      }
      cap.setLive(true);
      this.lastSound = 0;
      void this.startReplay();
      return info;
    } catch (e) {
      cap.setHear(`Can't capture: ${(e as Error).message ?? e}`, 'bad');
      return undefined;
    } finally {
      this.starting = false;
    }
  };

  closeStream = () => {
    this.stopReplay();
    if (useCaptureStore.getState().live) void native.close();
    useCaptureStore.getState().setLive(false);
  };

  async reopen() {
    this.closeStream();
    await ipc('start-capture');
  }

  stopReplay() {
    const r = this.replay;
    this.replay = null;
    useCaptureStore.getState().setReplayReady(false);
    if (!r) return;
    window.clearInterval(r.timer);
    for (const j of r.jobs) void j.output.cancel().catch(() => {});
  }

  private async replayJob(r: ReplaySession) {
    const prefs = useUiStore.getState().prefs;
    const job = await native.record(prefs.follow ? 'wide' : 'slice', useCaptureStore.getState().region);
    if (this.replay !== r) {
      void job.output.cancel().catch(() => {});
      return;
    }
    r.jobs.push(job);
  }

  async startReplay() {
    this.stopReplay();
    const prefs = useUiStore.getState().prefs;
    const cap = useCaptureStore.getState();
    if (!prefs.replayOn || !cap.live || this.activeRec || prefs.full) return;
    const r: ReplaySession = { jobs: [], timer: 0 };
    this.replay = r;
    const fail = (e: unknown) => {
      if (this.replay === r) {
        this.stopReplay();
        useCaptureStore.getState().setHear(`Instant replay stopped: ${(e as Error).message}`, 'bad');
      }
    };
    try {
      await this.replayJob(r);
    } catch (e) {
      fail(e);
      return;
    }
    if (this.replay !== r) return;
    cap.setReplayReady(true);
    r.timer = window.setInterval(() => {
      if (r.jobs.length > 1) void r.jobs.shift()?.output.cancel().catch(() => {});
      this.replayJob(r).catch(fail);
    }, (REPLAY_SECONDS + 2) * 1000);
  }

  async saveReplay() {
    const cap = useCaptureStore.getState();
    if (!this.replay?.jobs.length || cap.busy || this.activeRec) return;
    const r = this.replay;
    const job = r.jobs.shift()!;
    if ((performance.now() - job.at) / 1000 < 1) {
      r.jobs.unshift(job);
      return;
    }
    this.stopReplay();
    await this.saveTake(job, undefined, REPLAY_SECONDS);
  }

  onRegionChange(region: NonNullable<ReturnType<typeof useCaptureStore.getState>['region']>) {
    useCaptureStore.getState().setRegion(region);
    if (this.activeRec) return;
    if (this.replay) this.stopReplay();
    window.clearTimeout(this.settleTimer);
    this.settleTimer = window.setTimeout(() => void this.startReplay(), 700);
  }

  async toggleRecord() {
    if (this.activeRec) await this.stopRecording();
    else await this.startRecording();
  }

  async startRecording() {
    const cap = useCaptureStore.getState();
    const ui = useUiStore.getState();
    if (this.activeRec || cap.busy) return;
    if (!cap.live) {
      await ipc('start-capture');
      if (!useCaptureStore.getState().live) return;
    }
    cap.setBusy(true);
    this.stopReplay();
    ui.setNote(null);
    try {
      for (let n = ui.prefs.countdown; n > 0; n--) {
        this.syncOverlay(n);
        await new Promise((ok) => setTimeout(ok, 1000));
      }
      const full = useUiStore.getState().prefs.full;
      const region = useCaptureStore.getState().region;
      const job = await native.record(full ? 'full' : ui.prefs.follow ? 'wide' : 'slice', region);
      this.activeRec = {
        job,
        full,
        base: 0,
        at: performance.now(),
        paused: false,
        parts: [{ from: 0, to: null, x: region?.x ?? 0 }],
      };
    } catch (e) {
      ui.setNote({ text: `Recording failed: ${(e as Error).message ?? e}` });
    } finally {
      cap.setBusy(false);
      this.syncOverlay();
    }
  }

  async togglePause() {
    const r = this.activeRec;
    const cap = useCaptureStore.getState();
    if (!r || cap.busy) return;
    cap.setBusy(true);
    try {
      if (r.paused) {
        await r.job.resume();
        r.at = performance.now();
        r.paused = false;
        r.parts.push({ from: r.base, to: null, x: cap.region?.x ?? 0 });
      } else {
        const base = Number(await r.job.pause());
        r.base = base;
        r.paused = true;
        r.parts[r.parts.length - 1].to = base;
      }
    } catch (e) {
      useUiStore.getState().setNote({ text: `${(e as Error).message ?? e}` });
    } finally {
      cap.setBusy(false);
      if (this.activeRec) this.syncOverlay();
    }
  }

  undoPart() {
    const r = this.activeRec;
    if (!r?.paused || r.full) return;
    const last = [...r.parts].reverse().find((p) => !p.gone);
    if (last) {
      last.gone = true;
      this.syncOverlay();
    }
  }

  async stopRecording() {
    const r = this.activeRec;
    if (!r || useCaptureStore.getState().busy) return;
    if (r.full) {
      await this.saveScreen(r.job);
      return;
    }
    if (r.parts.every((p) => p.gone)) {
      this.activeRec = null;
      void r.job.output.cancel();
      this.syncOverlay();
      void this.startReplay();
      return;
    }
    this.activeRec = null;
    await this.saveTake(r.job, r.parts);
  }

  private async saveScreen(job: DawNativeJob) {
    const cap = useCaptureStore.getState();
    cap.setBusy(true);
    try {
      const seconds = await job.output.finalize();
      useUiStore.getState().setNote({
        text: `Saved ${clock(seconds)} to Videos\\DawReel`,
        showId: job.id,
        phoneId: job.id,
      });
    } catch (e) {
      useUiStore.getState().setNote({ text: `Recording could not be saved: ${(e as Error).message ?? e}` });
    } finally {
      this.activeRec = null;
      cap.setBusy(false);
      this.syncOverlay();
      void this.startReplay();
    }
  }

  private async saveTake(job: DawNativeJob, parts?: RecPart[], last = 0) {
    const cap = useCaptureStore.getState();
    cap.setBusy(true);
    try {
      const seconds = await job.output.finalize();
      if (job.error) throw new Error(job.error);
      let bytes = job.output.target.buffer;
      if (!bytes) throw new Error('Recording buffer empty.');
      let cuts: Array<{ t: number; x: number }> | null = null;
      let id = job.id;

      if (parts) {
        parts[parts.length - 1].to ??= seconds;
        const kept = parts.filter((p) => !p.gone && (p.to ?? 0) - p.from > 0.02);
        if (kept.length < parts.length) {
          id = await ipc('reel-create', bytes, { duration: seconds, thumb: '', strip: job.strip });
          bytes = await joinParts(
            id,
            kept.map((p) => ({ from: p.from, to: p.to ?? 0 })),
            inputFor,
            (p) => cap.setRec({ joiningPct: Math.round(p * 100) }),
          );
          cap.setRec({ joiningPct: null });
        }
        let t = 0;
        cuts = kept.map((p) => {
          const c = { t, x: p.x };
          t += (p.to ?? 0) - p.from;
          return c;
        });
      }

      const duration = await clipDuration(bytes);
      const edit = last && duration > last ? { start: duration - last } : null;
      const strip = job.strip && { ...job.strip, x: cuts?.[0]?.x ?? job.strip.x };
      const finalId = await ipc('reel-create', bytes, {
        id,
        duration,
        thumb: await thumbnail(bytes, strip),
        strip,
        cuts,
        edit,
      });
      await playback.openEditor(finalId, this.closeStream);
    } catch (e) {
      useUiStore.getState().showAlert({
        title: 'Recording could not be saved',
        message: String((e as Error).message ?? e),
        actions: [{ label: 'OK', tone: 'primary' }],
      });
    } finally {
      cap.setBusy(false);
      cap.setRec({ joiningPct: null });
      this.syncOverlay();
    }
  }

  async refreshReels() {
    const reels = await ipc('reel-list');
    useCaptureStore.getState().setReels(reels);
  }

  async refreshMicrophones() {
    const all = await ipc('microphones');
    useCaptureStore.getState().setMics(all);
    const cur = useUiStore.getState().prefs.mic;
    if (cur && !all.some((m) => m.id === cur)) {
      useUiStore.getState().setPref('mic', '');
    }
  }

  async refreshDisplays() {
    const ds = await ipc('displays');
    useCaptureStore.getState().setDisplays(ds);
  }

  isBusyOrRecording(): boolean {
    return Boolean(this.activeRec || useCaptureStore.getState().busy);
  }
}

export const captureController = new CaptureController();
