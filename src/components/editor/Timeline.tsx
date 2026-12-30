import {
  AudioWaveform,
  ChevronLeft,
  ChevronRight,
  Film,
  Magnet,
  Pause,
  Play,
  Redo2,
  Repeat,
  SkipBack,
  SkipForward,
  Type,
  Undo2,
  Volume2,
  VolumeX,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { outLength } from '../../engine/editorHelpers';
import { playback } from '../../engine/playback';
import { nearestBeat, snapTime, toFrame, toMs } from '../../engine/timeSnap';
import { clamp, fine, readStorage, writeStorage } from '../../lib/format';
import { cloneEdit, useEditorStore } from '../../store/useEditorStore';
import { gsap, still } from '../../lib/motion';
import { useUiStore } from '../../store/useUiStore';
import type { EditState } from '../../types/project';
import { ButtonGroup } from '../ui/ButtonGroup';
import { Tooltip } from '../ui/Tooltip';
import styles from './Timeline.module.css';

interface TextDragState {
  idx: number;
  mode: 'move' | 'from' | 'to';
  startX: number;
  origFrom: number;
  origTo: number;
  toEnd: boolean;
  before: EditState;
  moved: boolean;
}

interface ClipDragState {
  grab: 'start' | 'end' | 'head';
  startX: number;
  /** From the pointer to the edge, so taking hold of a handle does not move it. */
  offset: number;
  targets: number[];
  before: EditState;
  moved: boolean;
}

/** How close, in pixels on the screen, something has to be to pull. */
const SNAP_PX = 8;

function pickTickStep(visibleDuration: number): { major: number; minor: number } {
  if (visibleDuration <= 2.5) return { major: 0.5, minor: 0.1 };
  if (visibleDuration <= 5) return { major: 1, minor: 0.2 };
  if (visibleDuration <= 12) return { major: 1, minor: 0.5 };
  if (visibleDuration <= 25) return { major: 2, minor: 1 };
  if (visibleDuration <= 60) return { major: 5, minor: 1 };
  if (visibleDuration <= 120) return { major: 10, minor: 5 };
  return { major: 30, minor: 10 };
}

const MIN_ZOOM = 1;
const MAX_ZOOM = 20;

export function Timeline() {
  const waveRef = useRef<HTMLCanvasElement>(null);
  const thumbRef = useRef<HTMLCanvasElement>(null);
  const lanesScrollRef = useRef<HTMLDivElement>(null);
  const lanesRef = useRef<HTMLDivElement>(null);
  const waveRafRef = useRef(0);
  const clipDragRef = useRef<ClipDragState | null>(null);
  const textDragRef = useRef<TextDragState | null>(null);
  const panRef = useRef<{ startX: number; startScrollLeft: number; pointerId: number } | null>(null);
  const zoomRef = useRef(1);
  const zoomGoal = useRef(1);
  const zoomTween = useRef<gsap.core.Tween | null>(null);
  const [panning, setPanning] = useState(false);
  const [snapAt, setSnapAt] = useState<number | null>(null);

  const edit = useEditorStore((s) => s.edit);
  const media = useEditorStore((s) => s.media);
  const busy = useEditorStore((s) => s.busy);
  const playing = useEditorStore((s) => s.playing);
  const currentTime = useEditorStore((s) => s.currentTime);
  const selectedTextIdx = useEditorStore((s) => s.selectedTextIdx);
  const canUndo = useEditorStore((s) => s.history.length > 0);
  const canRedo = useEditorStore((s) => s.redoStack.length > 0);

  const prefs = useUiStore((s) => s.prefs);
  const setPref = useUiStore((s) => s.setPref);

  const [dockHeight, setDockHeight] = useState<number>(() =>
    clamp(Number(readStorage('timelineDockH', '172')) || 172, 124, 420),
  );
  const [clipHeight, setClipHeight] = useState<number>(() =>
    clamp(Number(readStorage('timelineClipH', '60')) || 60, 40, 180),
  );
  const [textHeights, setTextHeights] = useState<Record<number, number>>({});
  const [zoom, setZoom] = useState(1);
  const getTextH = (i: number) => textHeights[i] ?? 26;
  zoomRef.current = zoom;

  const duration = media?.duration || 1;

  const scheduleWaveRedraw = useCallback(() => {
    if (waveRafRef.current) return;
    waveRafRef.current = requestAnimationFrame(() => {
      waveRafRef.current = 0;
      const scroller = lanesScrollRef.current;
      const lanes = lanesRef.current;
      const wave = waveRef.current;
      if (!scroller || !lanes || !wave) return;
      const totalW = Math.max(1, lanes.clientWidth);
      const viewW = Math.max(1, scroller.clientWidth);
      const trackPad = 10;
      const innerW = Math.max(1, totalW - trackPad * 2);
      const visLeft = clamp(scroller.scrollLeft - trackPad, 0, innerW);
      const visRight = clamp(scroller.scrollLeft + viewW - trackPad, visLeft + 1, innerW);
      const tStart = (visLeft / innerW) * duration;
      const tEnd = (visRight / innerW) * duration;
      const cssW = Math.max(1, visRight - visLeft);
      wave.style.left = `${visLeft}px`;
      wave.style.width = `${cssW}px`;
      playback.drawWaveSlice(tStart, tEnd);
    });
  }, [duration]);

  const applyZoom = useCallback(
    (nextZoomRaw: number, anchorClientX?: number) => {
      const nextZoom = clamp(Math.round(nextZoomRaw * 100) / 100, MIN_ZOOM, MAX_ZOOM);
      const scroller = lanesScrollRef.current;
      const lanes = lanesRef.current;
      if (!scroller || !lanes) {
        setZoom(nextZoom);
        return;
      }
      const prevZoom = zoomRef.current;
      if (Math.abs(nextZoom - prevZoom) < 1e-3) return;

      const sr = scroller.getBoundingClientRect();
      const viewW = Math.max(1, scroller.clientWidth);
      const anchorOffset =
        anchorClientX !== undefined
          ? clamp(anchorClientX - sr.left, 0, viewW)
          : clamp(
              (useEditorStore.getState().currentTime / Math.max(0.001, duration)) *
                lanes.scrollWidth -
                scroller.scrollLeft,
              0,
              viewW,
            );
      const prevFrac = clamp(
        (scroller.scrollLeft + anchorOffset) / Math.max(1, lanes.scrollWidth),
        0,
        1,
      );

      zoomRef.current = nextZoom;
      setZoom(nextZoom);
      requestAnimationFrame(() => {
        const sc = lanesScrollRef.current;
        if (!sc) return;
        const newWidth = sc.clientWidth * nextZoom;
        sc.scrollLeft = clamp(prevFrac * newWidth - anchorOffset, 0, Math.max(0, newWidth - sc.clientWidth));
      });
    },
    [duration],
  );

  const stopZoom = useCallback(() => {
    zoomTween.current?.kill();
    zoomTween.current = null;
  }, []);

  /** The same, but gliding there. Quick presses add up. The spot under the mouse, or the playhead, stays put. */
  const zoomTo = useCallback(
    (how: (from: number) => number, anchorClientX?: number) => {
      const goal = clamp(Math.round(how(zoomTween.current ? zoomGoal.current : zoomRef.current) * 100) / 100, MIN_ZOOM, MAX_ZOOM);
      stopZoom();
      zoomGoal.current = goal;
      const sc = lanesScrollRef.current;
      const lanes = lanesRef.current;
      if (still() || !sc || !lanes) {
        applyZoom(goal, anchorClientX);
        return;
      }
      const at =
        anchorClientX !== undefined
          ? anchorClientX - sc.getBoundingClientRect().left
          : (useEditorStore.getState().currentTime / Math.max(0.001, duration)) * lanes.scrollWidth - sc.scrollLeft;
      const offset = clamp(at, 0, sc.clientWidth);
      const frac = (sc.scrollLeft + offset) / Math.max(1, lanes.scrollWidth);
      const now = { log: Math.log(zoomRef.current) };
      zoomTween.current = gsap.to(now, {
        log: Math.log(goal),
        duration: 0.28,
        ease: 'power3.out',
        onUpdate: () => {
          const next = Math.exp(now.log);
          zoomRef.current = next;
          flushSync(() => setZoom(next));
          sc.scrollLeft = frac * sc.clientWidth * next - offset;
        },
        onComplete: () => {
          zoomTween.current = null;
          setZoom(goal); // without the rounding of the logarithm
        },
      });
    },
    [applyZoom, duration, stopZoom],
  );
  useEffect(() => stopZoom, [stopZoom]);

  // Ctrl+MouseWheel zoom anchored to cursor position
  useEffect(() => {
    const scroller = lanesScrollRef.current;
    if (!scroller) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.22 : 1 / 1.22;
      zoomTo((z) => z * factor, e.clientX);
    };
    scroller.addEventListener('wheel', onWheel, { passive: false });
    return () => scroller.removeEventListener('wheel', onWheel);
  }, [zoomTo, media?.id]);

  // Ctrl+= / Ctrl+- / Ctrl+0 keyboard zoom anchored to playhead
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const tag = (e.target as HTMLElement | null)?.tagName ?? '';
      if (/INPUT|TEXTAREA|SELECT/.test(tag)) return;
      if (e.key === '=' || e.key === '+') {
        e.preventDefault();
        zoomTo((z) => z * 1.25);
      } else if (e.key === '-' || e.key === '_') {
        e.preventDefault();
        zoomTo((z) => z / 1.25);
      } else if (e.key === '0') {
        e.preventDefault();
        zoomTo(() => 1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [zoomTo]);

  const startVerticalResize = (
    e: React.PointerEvent,
    startVal: number,
    min: number,
    max: number,
    invert: boolean,
    onUpdate: (v: number) => void,
    onCommit?: (v: number) => void,
  ) => {
    e.stopPropagation();
    e.preventDefault();
    const startY = e.clientY;
    let latest = startVal;
    const onMove = (ev: PointerEvent) => {
      const delta = invert ? startY - ev.clientY : ev.clientY - startY;
      latest = Math.round(clamp(startVal + delta, min, max));
      onUpdate(latest);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      onCommit?.(latest);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  useEffect(() => {
    playback.attachThumbCanvas(thumbRef.current);
    playback.attachWaveCanvas(waveRef.current);
    scheduleWaveRedraw();
    return () => {
      playback.attachThumbCanvas(null);
      playback.attachWaveCanvas(null);
      if (waveRafRef.current) {
        cancelAnimationFrame(waveRafRef.current);
        waveRafRef.current = 0;
      }
    };
  }, [media?.id, scheduleWaveRedraw]);

  useEffect(() => {
    scheduleWaveRedraw();
  }, [zoom, clipHeight, dockHeight, scheduleWaveRedraw]);

  useEffect(() => {
    const scroller = lanesScrollRef.current;
    if (!scroller) return;
    const ro = new ResizeObserver(() => scheduleWaveRedraw());
    ro.observe(scroller);
    window.addEventListener('themechange', scheduleWaveRedraw);
    return () => {
      ro.disconnect();
      window.removeEventListener('themechange', scheduleWaveRedraw);
    };
  }, [scheduleWaveRedraw, media?.id]);

  const visibleDuration = duration / zoom;
  const tickStep = useMemo(() => pickTickStep(visibleDuration), [visibleDuration]);
  const ticks = useMemo(() => {
    const { major, minor } = tickStep;
    const items: Array<{ t: number; major: boolean }> = [];
    for (let t = 0; t <= duration + 0.001; t += minor) {
      const rounded = Math.round(t * 100) / 100;
      if (rounded > duration) break;
      const isMajor = Math.abs(rounded / major - Math.round(rounded / major)) < 1e-3;
      items.push({ t: rounded, major: isMajor });
    }
    return items;
  }, [duration, tickStep]);

  const beats = useMemo(() => {
    if (!edit?.snap || !edit.bpm) return [];
    const beat = 60 / edit.bpm;
    if (visibleDuration / beat > 160) return [];
    const out: number[] = [];
    for (let t = edit.phase - Math.floor(edit.phase / beat) * beat; t <= duration; t += beat) out.push(t);
    return out;
  }, [edit?.snap, edit?.bpm, edit?.phase, duration, visibleDuration]);

  if (!edit || !media) return null;

  const startPct = `${(edit.start / duration) * 100}%`;
  const endPct = `${(edit.end / duration) * 100}%`;
  const rightPct = `${(1 - edit.end / duration) * 100}%`;
  const headPct = `${(clamp(currentTime, 0, duration) / duration) * 100}%`;
  const now = Math.max(0, (currentTime - edit.start) / edit.speed);
  const total = outLength(edit);

  /** Not held inside the recording: the handles sit just outside their edge. */
  const rawTimeAt = (clientX: number) => {
    const r = lanesRef.current!.getBoundingClientRect();
    const innerLeft = r.left + 10;
    const innerW = Math.max(1, r.width - 20);
    return ((clientX - innerLeft) / innerW) * duration;
  };
  const timeAt = (clientX: number) => clamp(rawTimeAt(clientX), 0, duration);

  const fps = edit.fps || 60;
  const beat = edit.snap && edit.bpm ? { bpm: edit.bpm, phase: edit.phase } : null;
  const cuts = (media.cuts ?? []).slice(1).map((c) => c.t);
  const textTimes = (skip = -1) =>
    edit.texts.flatMap((item, i) =>
      i === skip
        ? []
        : [edit.start + (item.from ?? 0) * edit.speed, ...(item.to == null ? [] : [edit.start + item.to * edit.speed])],
    );
  /** Eight pixels in seconds, or nothing when the magnet is off or Alt is held. */
  const reach = (altKey: boolean) =>
    !prefs.snapGuides || altKey
      ? 0
      : (SNAP_PX / Math.max(1, lanesRef.current!.getBoundingClientRect().width - 20)) * duration;

  const handlePanDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 1) return;
    const scroller = lanesScrollRef.current;
    if (!scroller) return;
    e.preventDefault();
    e.stopPropagation();
    panRef.current = {
      startX: e.clientX,
      startScrollLeft: scroller.scrollLeft,
      pointerId: e.pointerId,
    };
    setPanning(true);
    scroller.setPointerCapture(e.pointerId);
  };

  const handlePanMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const pan = panRef.current;
    const scroller = lanesScrollRef.current;
    if (!pan || !scroller) return;
    scroller.scrollLeft = pan.startScrollLeft - (e.clientX - pan.startX);
  };

  const handlePanUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const pan = panRef.current;
    if (!pan) return;
    panRef.current = null;
    setPanning(false);
    try {
      e.currentTarget.releasePointerCapture(pan.pointerId);
    } catch {
      // ignore if already released
    }
  };

  const startClipDrag = (e: React.PointerEvent<HTMLDivElement>, grab: ClipDragState['grab']) => {
    clipDragRef.current = {
      grab,
      startX: e.clientX,
      offset: grab === 'head' ? 0 : edit[grab] - rawTimeAt(e.clientX),
      targets:
        grab === 'head'
          ? [edit.start, edit.end, ...cuts, ...textTimes()]
          : // Texts move along with the start, so only the end can line up with them.
            [0, duration, toFrame(currentTime, fps), ...cuts, ...(grab === 'end' ? textTimes() : [])],
      before: cloneEdit(edit),
      moved: false,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
    if (grab === 'head') moveHead(e);
  };

  const moveHead = (e: React.PointerEvent) => {
    const drag = clipDragRef.current!;
    const to = snapTime(timeAt(e.clientX), { fps, targets: drag.targets, within: reach(e.altKey), beat });
    setSnapAt(to.hit);
    playback.seek(to.t);
  };

  const handleRulerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || busy) return;
    startClipDrag(e, 'head');
  };

  const handleClipDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || busy) return;
    const target = e.target as HTMLElement;
    const handle = target.dataset.handle;
    const grab = handle === 'in' ? 'start' : handle === 'out' ? 'end' : 'head';
    if (grab !== 'head') {
      media.video.pause();
      useEditorStore.getState().setPlaying(false);
    }
    startClipDrag(e, grab);
  };

  const handleClipMove = (e: React.PointerEvent) => {
    const drag = clipDragRef.current;
    if (!drag) return;
    if (drag.grab === 'head') {
      moveHead(e);
      return;
    }
    if (!drag.moved) {
      if (Math.abs(e.clientX - drag.startX) <= 2) return;
      drag.moved = true;
      useEditorStore.getState().pushHistory(drag.before);
    }
    const t = rawTimeAt(e.clientX) + drag.offset;
    const within = reach(e.altKey);
    // "Snap beat" always goes to a beat; the magnet only pulls when something is near.
    const to =
      beat && !e.altKey
        ? { t: nearestBeat(t, beat.bpm, beat.phase), hit: nearestBeat(t, beat.bpm, beat.phase) }
        : snapTime(t, { fps, targets: drag.targets, within });
    playback.setEdge(drag.grab, to.t, true);
    const now = useEditorStore.getState().edit;
    setSnapAt(to.hit !== null && now && Math.abs(now[drag.grab] - to.hit) < 1e-6 ? to.hit : null);
  };

  const handleClipUp = () => {
    clipDragRef.current = null;
    setSnapAt(null);
  };

  const startTextDrag = (
    e: React.PointerEvent<HTMLDivElement>,
    idx: number,
    mode: TextDragState['mode'],
  ) => {
    if (e.button !== 0 || busy) return;
    e.stopPropagation();
    const item = edit.texts[idx];
    if (!item) return;
    const maxRel = Math.max(0.2, (edit.end - edit.start) / edit.speed);
    const origFrom = item.from ?? 0;
    const origTo = item.to == null ? maxRel : Math.max(origFrom + 0.1, item.to);
    useEditorStore.getState().setSelectedText(idx);
    textDragRef.current = {
      idx,
      mode,
      startX: e.clientX,
      origFrom,
      origTo,
      toEnd: item.to == null,
      before: cloneEdit(edit),
      moved: false,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const moveTextDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = textDragRef.current;
    const lanes = lanesRef.current;
    if (!drag || !lanes) return;
    const rect = lanes.getBoundingClientRect();
    const dxSec = ((e.clientX - drag.startX) / Math.max(1, rect.width - 20)) * duration;
    const dRel = dxSec / edit.speed;
    if (!drag.moved && Math.abs(e.clientX - drag.startX) <= 2) return;
    drag.moved = true;

    const maxRel = Math.max(0.2, (duration - edit.start) / edit.speed);
    const minLen = 0.2;
    let nextFrom = drag.origFrom;
    let nextTo = drag.origTo;

    if (drag.mode === 'move') {
      const len = drag.origTo - drag.origFrom;
      nextFrom = clamp(drag.origFrom + dRel, 0, Math.max(0, maxRel - len));
      nextTo = nextFrom + len;
    } else if (drag.mode === 'from') {
      nextFrom = clamp(drag.origFrom + dRel, 0, drag.origTo - minLen);
    } else {
      nextTo = clamp(drag.origTo + dRel, drag.origFrom + minLen, maxRel);
    }

    // Line up in the time of the recording, where the frames are.
    const abs = (rel: number) => edit.start + rel * edit.speed;
    const rel = (t: number) => Math.max(0, (t - edit.start) / edit.speed);
    const snap = {
      fps,
      targets: [edit.start, edit.end, toFrame(currentTime, fps), ...cuts, ...textTimes(drag.idx)],
      within: reach(e.altKey),
      beat,
    };
    const a = snapTime(abs(nextFrom), snap);
    const b = snapTime(abs(nextTo), snap);
    let hit: number | null = null;
    if (drag.mode === 'move') {
      // Whichever end is nearer to something decides, and the length stays.
      const pull = (s: typeof a, at: number) => (s.hit === null ? Infinity : Math.abs(s.hit - at));
      const byEnd = pull(b, abs(nextTo)) < pull(a, abs(nextFrom));
      const len = nextTo - nextFrom;
      nextFrom = byEnd ? Math.max(0, rel(b.t) - len) : rel(a.t);
      nextTo = nextFrom + len;
      hit = byEnd ? b.hit : a.hit;
    } else if (drag.mode === 'from') {
      nextFrom = Math.min(rel(a.t), drag.origTo - minLen);
      hit = a.hit;
    } else {
      nextTo = Math.max(rel(b.t), drag.origFrom + minLen);
      hit = b.hit;
    }
    setSnapAt(hit);
    // A text that runs to the end keeps doing so when the end moves later.
    const atEnd = Math.abs(abs(nextTo) - edit.end) < 0.5 / fps;
    useEditorStore.getState().updateText(drag.idx, {
      from: toMs(nextFrom),
      to: atEnd || (drag.mode === 'from' && drag.toEnd) ? null : toMs(nextTo),
    });
  };

  const endTextDrag = () => {
    const drag = textDragRef.current;
    if (!drag) return;
    textDragRef.current = null;
    setSnapAt(null);
    if (drag.moved) {
      const item = useEditorStore.getState().edit?.texts[drag.idx];
      if (item) {
        useEditorStore
          .getState()
          .commitTextDrag(drag.idx, { from: item.from, to: item.to }, drag.before);
        playback.scheduleSave();
      }
    } else {
      const item = edit.texts[drag.idx];
      if (item) {
        const rel = (currentTime - edit.start) / edit.speed;
        if (rel < (item.from ?? 0) || (item.to != null && rel >= item.to)) {
          playback.seek(edit.start + (item.from ?? 0) * edit.speed + 0.05);
        }
      }
    }
  };

  const fmtTick = (s: number) => {
    const m = Math.floor(s / 60);
    const sec = s % 60;
    if (tickStep.major < 1) {
      return `${m}:${sec.toFixed(1).padStart(4, '0')}`;
    }
    return `${m}:${String(Math.floor(sec)).padStart(2, '0')}`;
  };

  return (
    <section
      className={styles.dock}
      aria-label="Timeline"
      style={{ height: dockHeight }}
    >
      <div
        className={styles.dockSplitter}
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize timeline"
        onPointerDown={(e) =>
          startVerticalResize(
            e,
            dockHeight,
            124,
            420,
            true,
            setDockHeight,
            (v) => writeStorage('timelineDockH', String(v)),
          )
        }
      />
      <div className={styles.toolbar}>
        <ButtonGroup>
          <Tooltip label="Jump to trim start" side="top">
            <button
              type="button"
              className={styles.iconBtn}
              aria-label="Jump to start"
              disabled={busy}
              onClick={() => playback.seek(edit.start)}
            >
              <SkipBack size={13} fill="currentColor" strokeWidth={2} aria-hidden="true" />
            </button>
          </Tooltip>
          <Tooltip label="Previous frame" side="top">
            <button
              type="button"
              className={styles.iconBtn}
              aria-label="Previous frame"
              disabled={busy}
              onClick={() => playback.stepFrame(-1)}
            >
              <ChevronLeft size={14} strokeWidth={2.25} aria-hidden="true" />
            </button>
          </Tooltip>
          <Tooltip label="Play or pause preview (Space)" side="top">
            <button
              type="button"
              className={`${styles.iconBtn} ${styles.playMain}`}
              aria-label={playing ? 'Pause' : 'Play'}
              disabled={busy}
              onClick={() => playback.togglePlay()}
            >
              {playing ? (
                <Pause size={13} fill="currentColor" strokeWidth={2} aria-hidden="true" />
              ) : (
                <Play size={13} fill="currentColor" strokeWidth={2} aria-hidden="true" style={{ marginLeft: 1 }} />
              )}
            </button>
          </Tooltip>
          <Tooltip label="Next frame" side="top">
            <button
              type="button"
              className={styles.iconBtn}
              aria-label="Next frame"
              disabled={busy}
              onClick={() => playback.stepFrame(1)}
            >
              <ChevronRight size={14} strokeWidth={2.25} aria-hidden="true" />
            </button>
          </Tooltip>
          <Tooltip label="Jump to trim end" side="top">
            <button
              type="button"
              className={styles.iconBtn}
              aria-label="Jump to end"
              disabled={busy}
              onClick={() => playback.seek(edit.end)}
            >
              <SkipForward size={13} fill="currentColor" strokeWidth={2} aria-hidden="true" />
            </button>
          </Tooltip>
        </ButtonGroup>

        <span className={styles.time}>
          {fine(now)} <span className={styles.dur}>/ {fine(total)}</span>
        </span>

        <ButtonGroup>
          <Tooltip label="Mute or unmute preview" side="top">
            <button
              type="button"
              className={`${styles.iconBtn} ${prefs.mute ? 'on' : ''}`}
              aria-label="Mute"
              aria-pressed={prefs.mute}
              disabled={busy}
              onClick={() => {
                setPref('mute', !prefs.mute);
                playback.applyMute();
              }}
            >
              {prefs.mute ? (
                <VolumeX size={13} strokeWidth={2} aria-hidden="true" />
              ) : (
                <Volume2 size={13} strokeWidth={2} aria-hidden="true" />
              )}
            </button>
          </Tooltip>
          <Tooltip label="Loop playback" side="top">
            <button
              type="button"
              className={`${styles.iconBtn} ${prefs.loop ? 'on' : ''}`}
              aria-label="Loop"
              aria-pressed={prefs.loop}
              disabled={busy}
              onClick={() => setPref('loop', !prefs.loop)}
            >
              <Repeat size={13} strokeWidth={2.25} aria-hidden="true" />
            </button>
          </Tooltip>
        </ButtonGroup>

        <span className={styles.divider} aria-hidden="true" />

        <Tooltip label="Detected tempo used for beat snapping" side="top">
          <label className={styles.bpmLabel}>
            BPM
            <input
              type="number"
              className={styles.bpmInput}
              min={40}
              max={250}
              step={0.1}
              disabled={busy}
              aria-label="BPM"
              value={edit.bpm || ''}
              onChange={(e) => {
                const val = clamp(Number(e.target.value) || media.audio.bpm, 40, 250);
                useEditorStore.getState().patchEdit({ bpm: val });
                playback.scheduleSave();
              }}
            />
          </label>
        </Tooltip>

        <Tooltip label="Align trim edges to the nearest beat" side="top">
          <label className={`check ${styles.checkSm}`}>
            <input
              type="checkbox"
              disabled={busy}
              checked={edit.snap}
              onChange={(e) => {
                useEditorStore.getState().patchEdit({ snap: e.target.checked });
                playback.scheduleSave();
              }}
            />
            Snap beat
          </label>
        </Tooltip>

        <Tooltip label="Select the loudest 15 seconds" side="top">
          <button type="button" className={styles.bestBtn} disabled={busy} onClick={() => playback.pickBest(15)}>
            <AudioWaveform size={13} strokeWidth={2.25} aria-hidden="true" />
            15 s
          </button>
        </Tooltip>
        <Tooltip label="Select the loudest 30 seconds" side="top">
          <button type="button" className={styles.bestBtn} disabled={busy} onClick={() => playback.pickBest(30)}>
            <AudioWaveform size={13} strokeWidth={2.25} aria-hidden="true" />
            30 s
          </button>
        </Tooltip>

        <span className="grow" />

        <div className={styles.zoomGroup}>
          <Tooltip label="Zoom out (Ctrl+-)" side="top">
            <button
              type="button"
              className={styles.iconBtn}
              aria-label="Zoom out timeline"
              disabled={busy || zoom <= MIN_ZOOM}
              onClick={() => zoomTo((z) => z / 1.25)}
            >
              <ZoomOut size={13} strokeWidth={2} aria-hidden="true" />
            </button>
          </Tooltip>
          <input
            type="range"
            className={styles.zoomSlider}
            aria-label="Timeline zoom"
            min={0}
            max={1}
            step={0.005}
            disabled={busy}
            value={Math.log(zoom) / Math.log(MAX_ZOOM)}
            onChange={(e) => {
              stopZoom();
              applyZoom(MAX_ZOOM ** Number(e.target.value));
            }}
            onPointerUp={(e) => e.currentTarget.blur()}
          />
          <Tooltip label="Reset zoom (Ctrl+0)" side="top">
            <button
              type="button"
              className={styles.zoomPct}
              aria-label="Reset timeline zoom"
              disabled={busy || zoom === 1}
              onClick={() => zoomTo(() => 1)}
            >
              {Math.round(zoom * 100)}%
            </button>
          </Tooltip>
          <Tooltip label="Zoom in (Ctrl+= or Ctrl+wheel)" side="top">
            <button
              type="button"
              className={styles.iconBtn}
              aria-label="Zoom in timeline"
              disabled={busy || zoom >= MAX_ZOOM}
              onClick={() => zoomTo((z) => z * 1.25)}
            >
              <ZoomIn size={13} strokeWidth={2} aria-hidden="true" />
            </button>
          </Tooltip>
        </div>

        <span className={styles.divider} aria-hidden="true" />

        <ButtonGroup>
          <Tooltip label="Undo (Ctrl+Z)" side="top">
            <button
              type="button"
              className={styles.iconBtn}
              aria-label="Undo"
              disabled={busy || !canUndo}
              onClick={() => {
                if (useEditorStore.getState().undo()) {
                  playback.applySound();
                  playback.scheduleSave();
                }
              }}
            >
              <Undo2 size={13} strokeWidth={2.25} aria-hidden="true" />
            </button>
          </Tooltip>
          <Tooltip label="Redo (Ctrl+Shift+Z)" side="top">
            <button
              type="button"
              className={styles.iconBtn}
              aria-label="Redo"
              disabled={busy || !canRedo}
              onClick={() => {
                if (useEditorStore.getState().redo()) {
                  playback.applySound();
                  playback.scheduleSave();
                }
              }}
            >
              <Redo2 size={13} strokeWidth={2.25} aria-hidden="true" />
            </button>
          </Tooltip>
        </ButtonGroup>

        <ButtonGroup>
          <Tooltip label="Snap to edges, texts and the playhead (hold Alt to skip)" side="top">
            <button
              type="button"
              className={`${styles.iconBtn} ${prefs.snapGuides ? 'on' : ''}`}
              aria-label="Snap guides"
              aria-pressed={prefs.snapGuides}
              disabled={busy}
              onClick={() => setPref('snapGuides', !prefs.snapGuides)}
            >
              <Magnet size={13} strokeWidth={2} aria-hidden="true" />
            </button>
          </Tooltip>
        </ButtonGroup>

        <Tooltip label="Show what a phone app puts on top of your reel (not in the export)" side="top">
          <button
            type="button"
            role="switch"
            className={styles.switch}
            aria-checked={prefs.safeZone}
            disabled={busy}
            onClick={() => setPref('safeZone', !prefs.safeZone)}
          >
            <span className={styles.switchTrack} aria-hidden="true" />
            Safe area
          </button>
        </Tooltip>
      </div>

      <div className={styles.body}>
        <div className={styles.labels} aria-hidden="true">
          <div className={styles.labelRuler} />
          <div className={styles.labelClip} style={{ height: clipHeight }}>
            <Film size={12} strokeWidth={2} />
            Clip
          </div>
          {edit.texts.length > 0 && (
            <div className={styles.textRows}>
              {edit.texts.map((_, i) => (
                <div
                  key={i}
                  className={styles.labelText}
                  style={{ height: getTextH(i), marginTop: 0 }}
                >
                  <Type size={11} strokeWidth={2} />
                </div>
              ))}
            </div>
          )}
        </div>

        <div
          ref={lanesScrollRef}
          className={`${styles.lanesScroll} ${panning ? styles.panning : ''}`}
          onScroll={scheduleWaveRedraw}
          onPointerDownCapture={handlePanDown}
          onMouseDown={(e) => {
            if (e.button === 1) e.preventDefault();
          }}
          onPointerMove={handlePanMove}
          onPointerUp={handlePanUp}
          onPointerCancel={handlePanUp}
          onAuxClick={(e) => {
            if (e.button === 1) e.preventDefault();
          }}
        >
          <div
            ref={lanesRef}
            className={styles.lanesWrap}
            style={{ width: zoom === 1 ? '100%' : `${(zoom * 100).toFixed(2)}%` }}
          >
            <div className={styles.rulerOuter}>
              <div
                className={styles.ruler}
                onPointerDown={handleRulerDown}
                onPointerMove={handleClipMove}
                onPointerUp={handleClipUp}
                onPointerCancel={handleClipUp}
              >
                {ticks.map((tk) => (
                  <div key={tk.t}>
                    <div
                      className={`${styles.tick} ${tk.major ? styles.tickMajor : styles.tickMinor}`}
                      style={{ left: `${(tk.t / duration) * 100}%` }}
                    />
                    {tk.major && (
                      <span
                        className={`${styles.tickLabel} ${tk.t === 0 ? styles.tickLabelFirst : ''}`}
                        style={{ left: `${(tk.t / duration) * 100}%` }}
                      >
                        {fmtTick(tk.t)}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </div>

            <div className={styles.clipOuter} style={{ height: clipHeight }}>
              <div
                className={styles.clipTrack}
                style={{ height: clipHeight }}
                onPointerDown={handleClipDown}
                onPointerMove={handleClipMove}
                onPointerUp={handleClipUp}
                onPointerCancel={handleClipUp}
              >
                <canvas
                  ref={thumbRef}
                  className={styles.thumbs}
                  width={1800}
                  height={76}
                  aria-hidden="true"
                />
                <canvas
                  ref={waveRef}
                  className={styles.wave}
                  aria-label="Audio waveform"
                />
                {beats.map((t) => (
                  <div key={t} className={styles.beat} style={{ left: `${(t / duration) * 100}%` }} />
                ))}
                <div className={`${styles.shade} ${styles.shadeL}`} style={{ width: startPct }} />
                <div className={`${styles.shade} ${styles.shadeR}`} style={{ width: rightPct }} />
                <div
                  className={styles.trimFrame}
                  style={{ left: startPct, right: rightPct }}
                />
                <Tooltip label="Drag start edge (I or arrows)" side="top">
                  <div
                    data-handle="in"
                    className={`${styles.handle} ${styles.handleIn}`}
                    style={{ left: startPct }}
                    tabIndex={0}
                    role="slider"
                    aria-label="Trim start"
                    aria-valuenow={Math.round(edit.start * 10) / 10}
                    onKeyDown={(e) => {
                      const dir = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
                      if (dir && !busy) {
                        e.preventDefault();
                        const step = edit.snap && edit.bpm ? 60 / edit.bpm : e.shiftKey ? 0.5 : 1 / fps;
                        useEditorStore.getState().pushHistory();
                        playback.setEdge('start', edit.start + dir * step);
                      }
                    }}
                  />
                </Tooltip>
                <Tooltip label="Drag end edge (O or arrows)" side="top">
                  <div
                    data-handle="out"
                    className={`${styles.handle} ${styles.handleOut}`}
                    style={{ left: endPct }}
                    tabIndex={0}
                    role="slider"
                    aria-label="Trim end"
                    aria-valuenow={Math.round(edit.end * 10) / 10}
                    onKeyDown={(e) => {
                      const dir = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
                      if (dir && !busy) {
                        e.preventDefault();
                        const step = edit.snap && edit.bpm ? 60 / edit.bpm : e.shiftKey ? 0.5 : 1 / fps;
                        useEditorStore.getState().pushHistory();
                        playback.setEdge('end', edit.end + dir * step);
                      }
                    }}
                  />
                </Tooltip>
              </div>
              <div
                className={styles.trackResizer}
                aria-label="Resize clip track height"
                onPointerDown={(e) =>
                  startVerticalResize(
                    e,
                    clipHeight,
                    40,
                    180,
                    false,
                    setClipHeight,
                    (v) => writeStorage('timelineClipH', String(v)),
                  )
                }
              />
            </div>

          {edit.texts.length > 0 && (
            <div className={styles.textRows}>
              {edit.texts.map((item, i) => {
                const absFrom = clamp(edit.start + (item.from ?? 0) * edit.speed, 0, duration);
                const absTo =
                  item.to == null
                    ? clamp(edit.end, absFrom + 0.05, duration)
                    : clamp(edit.start + item.to * edit.speed, absFrom + 0.05, duration);
                const leftPct = (absFrom / duration) * 100;
                const widthPct = Math.max(1.2, ((absTo - absFrom) / duration) * 100);
                const isSel = i === selectedTextIdx;
                const label = (item.text || '').replace(/\s+/g, ' ').trim() || 'Empty text';

                return (
                  <div key={i} className={styles.textLane} style={{ height: getTextH(i) }}>
                    <div
                      className={`${styles.textBar} ${isSel ? styles.textBarSel : ''}`}
                      style={{ left: `${leftPct}%`, width: `${Math.min(100 - leftPct, widthPct)}%` }}
                      onPointerDown={(e) => startTextDrag(e, i, 'move')}
                      onPointerMove={moveTextDrag}
                      onPointerUp={endTextDrag}
                      onPointerCancel={endTextDrag}
                    >
                      <div
                        className={`${styles.edge} ${styles.edgeL}`}
                        onPointerDown={(e) => startTextDrag(e, i, 'from')}
                        onPointerMove={moveTextDrag}
                        onPointerUp={endTextDrag}
                        onPointerCancel={endTextDrag}
                      />
                      <span className={styles.barLabel}>{label}</span>
                      <div
                        className={`${styles.edge} ${styles.edgeR}`}
                        onPointerDown={(e) => startTextDrag(e, i, 'to')}
                        onPointerMove={moveTextDrag}
                        onPointerUp={endTextDrag}
                        onPointerCancel={endTextDrag}
                      />
                    </div>
                    <div
                      className={styles.trackResizer}
                      aria-label={`Resize text track ${i + 1}`}
                      onPointerDown={(e) =>
                        startVerticalResize(e, getTextH(i), 20, 72, false, (v) =>
                          setTextHeights((prev) => ({ ...prev, [i]: v })),
                        )
                      }
                    />
                  </div>
                );
              })}
            </div>
          )}

          <div className={styles.playheadTrack}>
            <div className={styles.playhead} style={{ left: headPct }} />
            {snapAt !== null && <div className={styles.snapLine} style={{ left: `${(snapAt / duration) * 100}%` }} />}
          </div>
          </div>
        </div>
      </div>
    </section>
  );
}
