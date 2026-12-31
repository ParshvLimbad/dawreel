import * as Popover from '@radix-ui/react-popover';
import {
  ArrowDown,
  ArrowLeftToLine,
  ArrowRightToLine,
  ArrowUp,
  AudioWaveform,
  ChevronLeft,
  ChevronRight,
  Copy,
  Film,
  GripVertical,
  Magnet,
  Maximize2,
  MousePointer2,
  Pause,
  Pencil,
  Play,
  Plus,
  Redo2,
  Repeat,
  RotateCcw,
  Scissors,
  SkipBack,
  SkipForward,
  SplitSquareHorizontal,
  Trash2,
  Undo2,
  Volume2,
  VolumeX,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { outLength } from '../../engine/editorHelpers';
import { playback } from '../../engine/playback';
import { toFrame, toMs } from '../../engine/timeSnap';
import {
  activeSegments,
  collectSnapTargets,
  formatDelta,
  formatTimecode,
  pickTickStep,
  slipWindow,
  snapRange,
  snapTime,
  splitSegmentsAt,
  splitTextLayerTiming,
  visibleBeats,
  type TimelineSnapKind,
  type TimelineSnapTarget,
} from '../../engine/timeline';
import { clamp, fine, readStorage, writeStorage } from '../../lib/format';
import { cloneEdit, useEditorStore } from '../../store/useEditorStore';
import { gsap, still } from '../../lib/motion';
import { useUiStore } from '../../store/useUiStore';
import type { EditState } from '../../types/project';
import { ButtonGroup } from '../ui/ButtonGroup';
import { Tooltip } from '../ui/Tooltip';
import styles from './Timeline.module.css';
import { TimelineMenu, type TimelineMenuEntry } from './TimelineMenu';

export type TimelineTool = 'select' | 'blade';

interface ClipDragState {
  mode: 'start' | 'end' | 'head' | 'slip' | 'fadeIn' | 'fadeOut' | 'videoFadeIn' | 'videoFadeOut';
  startX: number;
  origStart: number;
  origEnd: number;
  origFadeIn: number;
  origFadeOut: number;
  before: EditState;
  moved: boolean;
}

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

interface HudReadout {
  time: number;
  label: string;
  tone?: 'default' | 'skim' | 'blade';
}

interface MenuState {
  x: number;
  y: number;
  items: TimelineMenuEntry[];
}

interface TrackDragState {
  fromIdx: number;
  targetIdx: number;
  dy: number;
  draggedH: number;
}

const MIN_ZOOM = 1;
const MAX_ZOOM = 20;
const TRACK_PAD = 0;
const SNAP_PX = 8;

export function Timeline() {
  const waveRef = useRef<HTMLCanvasElement>(null);
  const thumbRef = useRef<HTMLCanvasElement>(null);
  const rulerRowRef = useRef<HTMLDivElement>(null);
  const rulerScrollRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const lanesScrollRef = useRef<HTMLDivElement>(null);
  const lanesRef = useRef<HTMLDivElement>(null);
  const waveRafRef = useRef(0);
  const clipDragRef = useRef<ClipDragState | null>(null);
  const textDragRef = useRef<TextDragState | null>(null);
  const panRef = useRef<{ startX: number; startScrollLeft: number; pointerId: number } | null>(null);
  const zoomRef = useRef(1);
  const lastScrollRef = useRef<number | null>(null);
  const pendingZoomRef = useRef<{ anchorTime: number; anchorOffset: number } | null>(null);
  const zoomGoal = useRef(1);
  const zoomTween = useRef<gsap.core.Tween | null>(null);

  const [panning, setPanning] = useState(false);
  const [tool, setTool] = useState<TimelineTool>('select');
  const [snapGuide, setSnapGuide] = useState<{ time: number; kind: TimelineSnapKind } | null>(null);
  const [hud, setHud] = useState<HudReadout | null>(null);
  const [skimTime, setSkimTime] = useState<number | null>(null);
  const [bladeTime, setBladeTime] = useState<number | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [beatMenuOpen, setBeatMenuOpen] = useState(false);
  const [trackDrag, setTrackDrag] = useState<TrackDragState | null>(null);
  const [clipSelected, setClipSelected] = useState(false);
  const [selectedSegIdx, setSelectedSegIdx] = useState(-1);

  const edit = useEditorStore((s) => s.edit);
  const media = useEditorStore((s) => s.media);
  const busy = useEditorStore((s) => s.busy);
  const playing = useEditorStore((s) => s.playing);
  const shuttleRate = useEditorStore((s) => s.shuttleRate);
  const currentTime = useEditorStore((s) => s.currentTime);
  const selectedTextIdx = useEditorStore((s) => s.selectedTextIdx);
  const canUndo = useEditorStore((s) => s.history.length > 0);
  const canRedo = useEditorStore((s) => s.redoStack.length > 0);

  const prefs = useUiStore((s) => s.prefs);
  const setPref = useUiStore((s) => s.setPref);

  const [dockHeight, setDockHeight] = useState<number>(() =>
    clamp(Number(readStorage('timelineDockH', '184')) || 184, 128, 440),
  );
  const [clipHeight, setClipHeight] = useState<number>(() =>
    clamp(Number(readStorage('timelineClipH', '64')) || 64, 42, 180),
  );
  const [textHeights, setTextHeights] = useState<Record<number, number>>({});
  const [zoom, setZoom] = useState(1);
  const getTextH = (i: number) => textHeights[i] ?? 26;
  zoomRef.current = zoom;

  const duration = media?.duration || 1;

  const redrawWaveNow = useCallback(() => {
    const scroller = lanesScrollRef.current;
    const lanes = lanesRef.current;
    const wave = waveRef.current;
    if (!scroller || !lanes || !wave) return;
    const totalW = Math.max(1, lanes.clientWidth);
    const viewW = Math.max(1, scroller.clientWidth);
    const innerW = Math.max(1, totalW - TRACK_PAD * 2);
    const visLeft = clamp(scroller.scrollLeft - TRACK_PAD, 0, innerW);
    const visRight = clamp(scroller.scrollLeft + viewW - TRACK_PAD, visLeft + 1, innerW);
    const tStart = (visLeft / innerW) * duration;
    const tEnd = (visRight / innerW) * duration;
    const cssW = Math.max(1, visRight - visLeft);
    wave.style.left = `${visLeft}px`;
    wave.style.width = `${cssW}px`;
    playback.drawWaveSlice(tStart, tEnd);
  }, [duration]);

  const scheduleWaveRedraw = useCallback(() => {
    if (waveRafRef.current) return;
    waveRafRef.current = requestAnimationFrame(() => {
      waveRafRef.current = 0;
      redrawWaveNow();
    });
  }, [redrawWaveNow]);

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
      const prevInnerW = Math.max(1, lanes.clientWidth - TRACK_PAD * 2);
      const playX =
        TRACK_PAD + (clamp(useEditorStore.getState().currentTime, 0, duration) / duration) * prevInnerW;
      const anchorOffset =
        anchorClientX !== undefined
          ? clamp(anchorClientX - sr.left, 0, viewW)
          : clamp(playX - scroller.scrollLeft, 0, viewW);
      const anchorTime = clamp(
        ((scroller.scrollLeft + anchorOffset - TRACK_PAD) / prevInnerW) * duration,
        0,
        duration,
      );

      pendingZoomRef.current = { anchorTime, anchorOffset };
      zoomRef.current = nextZoom;
      setZoom(nextZoom);
    },
    [duration],
  );

  // Apply scroll anchor & redraw waveform synchronously before paint so zoom never jumps or stretches.
  useLayoutEffect(() => {
    const pending = pendingZoomRef.current;
    const scroller = lanesScrollRef.current;
    const lanes = lanesRef.current;
    if (pending && scroller && lanes) {
      pendingZoomRef.current = null;
      const newInnerW = Math.max(1, lanes.clientWidth - TRACK_PAD * 2);
      const maxScroll = Math.max(0, lanes.clientWidth - scroller.clientWidth);
      const nextScroll = clamp(
        TRACK_PAD + (pending.anchorTime / duration) * newInnerW - pending.anchorOffset,
        0,
        maxScroll,
      );
      scroller.scrollLeft = nextScroll;
      if (rulerScrollRef.current) rulerScrollRef.current.scrollLeft = nextScroll;
      lastScrollRef.current = nextScroll;
    }
    redrawWaveNow();
  }, [zoom, duration, redrawWaveNow]);

  const stopZoom = useCallback(() => {
    zoomTween.current?.kill();
    zoomTween.current = null;
  }, []);

  /** Smooth gliding zoom keeping the cursor or playhead anchored in place. */
  const zoomTo = useCallback(
    (how: (from: number) => number, anchorClientX?: number) => {
      const goal = clamp(
        Math.round(how(zoomTween.current ? zoomGoal.current : zoomRef.current) * 100) / 100,
        MIN_ZOOM,
        MAX_ZOOM,
      );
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
          const left = clamp(
            frac * sc.clientWidth * next - offset,
            0,
            Math.max(0, lanes.clientWidth - sc.clientWidth),
          );
          sc.scrollLeft = left;
          if (rulerScrollRef.current) rulerScrollRef.current.scrollLeft = left;
          lastScrollRef.current = left;
          redrawWaveNow();
        },
        onComplete: () => {
          zoomTween.current = null;
          setZoom(goal);
        },
      });
    },
    [applyZoom, duration, redrawWaveNow, stopZoom],
  );
  useEffect(() => stopZoom, [stopZoom]);

  // Page-scroll auto-follow: flip cleanly to the next/previous full page when the playhead exits.
  useEffect(() => {
    if (!playing || zoom <= 1 || clipDragRef.current || textDragRef.current || panRef.current) return;
    const scroller = lanesScrollRef.current;
    const lanes = lanesRef.current;
    if (!scroller || !lanes) return;
    const innerW = Math.max(1, lanes.clientWidth - TRACK_PAD * 2);
    const playX = TRACK_PAD + (clamp(currentTime, 0, duration) / duration) * innerW;
    const viewW = scroller.clientWidth;
    const left = scroller.scrollLeft;
    const maxScroll = Math.max(0, lanes.clientWidth - viewW);

    if (shuttleRate >= 0) {
      if (playX >= left + viewW - 6 && left < maxScroll) {
        const nextLeft = clamp(playX - TRACK_PAD, 0, maxScroll);
        scroller.scrollLeft = nextLeft;
        if (rulerScrollRef.current) rulerScrollRef.current.scrollLeft = nextLeft;
        lastScrollRef.current = nextLeft;
        redrawWaveNow();
      } else if (playX < left + TRACK_PAD) {
        const nextLeft = clamp(Math.floor((playX - TRACK_PAD) / Math.max(1, viewW)) * viewW, 0, maxScroll);
        scroller.scrollLeft = nextLeft;
        if (rulerScrollRef.current) rulerScrollRef.current.scrollLeft = nextLeft;
        lastScrollRef.current = nextLeft;
        redrawWaveNow();
      }
    } else if (playX <= left + TRACK_PAD && left > 0) {
      const nextLeft = clamp(playX - (viewW - TRACK_PAD), 0, maxScroll);
      scroller.scrollLeft = nextLeft;
      if (rulerScrollRef.current) rulerScrollRef.current.scrollLeft = nextLeft;
      lastScrollRef.current = nextLeft;
      redrawWaveNow();
    }
  }, [playing, shuttleRate, currentTime, duration, zoom, redrawWaveNow]);

  // Wheel gestures: Ctrl/Alt+Wheel = cursor zoom; Shift+Wheel or plain vertical wheel when zoomed = horizontal pan.
  useEffect(() => {
    const scroller = lanesScrollRef.current;
    if (!scroller) return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.22 : 1 / 1.22;
        zoomTo((z) => z * factor, e.clientX);
        return;
      }
      if (e.shiftKey && Math.abs(e.deltaY) > 0) {
        e.preventDefault();
        scroller.scrollLeft += e.deltaY;
        return;
      }
      if (
        zoomRef.current > 1 &&
        Math.abs(e.deltaY) > Math.abs(e.deltaX) &&
        scroller.scrollWidth > scroller.clientWidth + 1
      ) {
        e.preventDefault();
        scroller.scrollLeft += e.deltaY;
      }
    };
    scroller.addEventListener('wheel', onWheel, { passive: false });
    return () => scroller.removeEventListener('wheel', onWheel);
  }, [zoomTo, media?.id]);

  // Keyboard shortcuts specific to Timeline tools/zoom.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const st = useEditorStore.getState();
      if (!st.media || !st.edit || st.busy || st.editingTextIdx >= 0) return;
      const tag = (e.target as HTMLElement | null)?.tagName ?? '';
      if (/INPUT|TEXTAREA|SELECT/.test(tag)) return;
      const mod = e.ctrlKey || e.metaKey;

      if (mod && (e.key === '=' || e.key === '+')) {
        e.preventDefault();
        zoomTo((z) => z * 1.25);
        return;
      }
      if (mod && (e.key === '-' || e.key === '_')) {
        e.preventDefault();
        zoomTo((z) => z / 1.25);
        return;
      }
      if (mod && e.key === '0') {
        e.preventDefault();
        zoomTo(() => 1);
        return;
      }
      if (e.shiftKey && !mod && e.code === 'KeyZ') {
        e.preventDefault();
        zoomTo(() => 1);
        return;
      }
      if (!mod && !e.altKey && !e.shiftKey && e.code === 'KeyA') {
        setTool('select');
        setBladeTime(null);
        return;
      }
      if (!mod && !e.altKey && !e.shiftKey && e.code === 'KeyB') {
        setTool((prev) => (prev === 'blade' ? 'select' : 'blade'));
        return;
      }
      if (e.key === 'Escape') {
        if (tool === 'blade') {
          e.stopPropagation();
          setTool('select');
          setBladeTime(null);
        }
        setClipSelected(false);
        setSelectedSegIdx(-1);
        return;
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && clipSelected && selectedSegIdx >= 0 && st.selectedTextIdx < 0) {
        const segs = activeSegments(st.edit);
        if (segs.length > 1) {
          e.preventDefault();
          if (st.deleteClipSegment(selectedSegIdx)) {
            setSelectedSegIdx(-1);
            playback.scheduleSave();
          }
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [zoomTo, tool, clipSelected, selectedSegIdx]);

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

  const syncScrollbarGutter = useCallback(() => {
    const body = bodyRef.current;
    const rulerRow = rulerRowRef.current;
    if (!body || !rulerRow) return;
    const sbw = Math.max(0, body.offsetWidth - body.clientWidth);
    rulerRow.style.paddingRight = sbw ? `${sbw}px` : '';
  }, []);

  useEffect(() => {
    const scroller = lanesScrollRef.current;
    const body = bodyRef.current;
    if (!scroller) return;
    syncScrollbarGutter();
    const ro = new ResizeObserver(() => {
      syncScrollbarGutter();
      scheduleWaveRedraw();
    });
    ro.observe(scroller);
    if (body) ro.observe(body);
    window.addEventListener('themechange', scheduleWaveRedraw);
    return () => {
      ro.disconnect();
      window.removeEventListener('themechange', scheduleWaveRedraw);
    };
  }, [scheduleWaveRedraw, syncScrollbarGutter, media?.id]);

  useLayoutEffect(() => {
    syncScrollbarGutter();
  }, [clipHeight, dockHeight, textHeights, edit?.texts.length, syncScrollbarGutter]);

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

  const beatLines = useMemo(() => {
    if (!edit || !edit.snap || !edit.bpm) return [];
    return visibleBeats(0, duration, duration, edit.bpm, edit.phase, 180);
  }, [edit?.snap, edit?.bpm, edit?.phase, duration]);

  if (!edit || !media) return null;

  const startPct = `${(edit.start / duration) * 100}%`;
  const endPct = `${(edit.end / duration) * 100}%`;
  const rightPct = `${(1 - edit.end / duration) * 100}%`;
  const trimLenPct = `${((edit.end - edit.start) / duration) * 100}%`;
  const headPct = `${(clamp(currentTime, 0, duration) / duration) * 100}%`;
  const now = Math.max(0, (currentTime - edit.start) / edit.speed);
  const total = outLength(edit);

  const innerTrackWidth = () => {
    const r = lanesRef.current?.getBoundingClientRect();
    return Math.max(1, (r?.width ?? 1) - TRACK_PAD * 2);
  };

  const snapThresholdSec = () => (SNAP_PX / innerTrackWidth()) * duration;

  const timeAt = (clientX: number) => {
    const r = lanesRef.current!.getBoundingClientRect();
    const innerLeft = r.left + TRACK_PAD;
    const innerW = Math.max(1, r.width - TRACK_PAD * 2);
    return clamp(((clientX - innerLeft) / innerW) * duration, 0, duration);
  };

  const fps = edit.fps || 60;

  const getSnapTargets = (opts?: {
    excludeTextIdx?: number;
    includePlayhead?: boolean;
    includeTrim?: boolean;
  }): TimelineSnapTarget[] =>
    collectSnapTargets({
      duration,
      edit,
      currentTime: useEditorStore.getState().currentTime,
      cuts: media.cuts,
      excludeTextIdx: opts?.excludeTextIdx,
      includePlayhead: opts?.includePlayhead,
      includeTrim: opts?.includeTrim,
      includeBeats: edit.snap,
    });

  const clipSegs = useMemo(
    () => (edit ? activeSegments(edit) : []),
    [edit?.start, edit?.end, edit?.segments],
  );

  const canSplitClipAtPlayhead = Boolean(edit && splitSegmentsAt(clipSegs, currentTime, 0.25));

  const canSplitAnyAtPlayhead = (() => {
    const maxRel = Math.max(0.2, (duration - edit.start) / edit.speed);
    const rel = (currentTime - edit.start) / edit.speed;
    if (selectedTextIdx >= 0 && edit.texts[selectedTextIdx]) {
      const l = edit.texts[selectedTextIdx];
      if (splitTextLayerTiming(l.from, l.to, rel, maxRel)) return true;
    }
    if (clipSelected && canSplitClipAtPlayhead) return true;
    if (edit.texts.some((l) => Boolean(splitTextLayerTiming(l.from, l.to, rel, maxRel)))) return true;
    return canSplitClipAtPlayhead;
  })();

  const handleSplitAtPlayhead = () => {
    const st = useEditorStore.getState();
    if (!st.edit || !st.media || st.busy) return;
    const maxRel = Math.max(0.2, (st.media.duration - st.edit.start) / st.edit.speed);
    const tNow = st.media.video.currentTime;
    const rel = (tNow - st.edit.start) / st.edit.speed;
    if (st.selectedTextIdx >= 0 && st.edit.texts[st.selectedTextIdx]) {
      if (st.splitTextAt(st.selectedTextIdx, rel, maxRel)) {
        playback.scheduleSave();
        return;
      }
    }
    if (clipSelected) {
      if (st.splitClipAt(tNow)) {
        playback.scheduleSave();
        return;
      }
    }
    for (let i = st.edit.texts.length - 1; i >= 0; i--) {
      if (st.splitTextAt(i, rel, maxRel)) {
        playback.scheduleSave();
        return;
      }
    }
    if (st.splitClipAt(tNow)) {
      setClipSelected(true);
      playback.scheduleSave();
    }
  };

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
    const nextLeft = pan.startScrollLeft - (e.clientX - pan.startX);
    scroller.scrollLeft = nextLeft;
    if (rulerScrollRef.current) rulerScrollRef.current.scrollLeft = scroller.scrollLeft;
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

  const beginClipDrag = (
    e: React.PointerEvent<HTMLElement>,
    mode: ClipDragState['mode'],
  ) => {
    if (e.button !== 0 || busy) return;
    e.stopPropagation();
    if (mode !== 'head') {
      playback.stopShuttle();
      media.video.pause();
      media.own?.video.pause();
      useEditorStore.getState().setPlaying(false);
    }
    clipDragRef.current = {
      mode,
      startX: e.clientX,
      origStart: edit.start,
      origEnd: edit.end,
      origFadeIn: edit.fadeIn,
      origFadeOut: edit.fadeOut,
      before: cloneEdit(edit),
      moved: false,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
    const rawT = timeAt(e.clientX);
    if (mode === 'head') {
      const bypass = e.altKey || !prefs.snapGuides;
      const snapped = bypass
        ? { time: toFrame(rawT, fps), target: null }
        : snapTime(rawT, getSnapTargets({ includePlayhead: false }), snapThresholdSec());
      playback.seek(snapped.time);
      setSnapGuide(snapped.target ? { time: snapped.target.time, kind: snapped.target.kind } : null);
      setHud({ time: snapped.time, label: formatTimecode(snapped.time) });
    } else if (mode === 'start' || mode === 'end') {
      const bypass = e.altKey || !prefs.snapGuides;
      const snapped = bypass
        ? { time: toFrame(rawT, fps), target: null }
        : snapTime(rawT, getSnapTargets({ includeTrim: false }), snapThresholdSec());
      playback.setEdge(mode, snapped.time, true, false);
      setSnapGuide(snapped.target ? { time: snapped.target.time, kind: snapped.target.kind } : null);
      setHud({
        time: snapped.time,
        label: `${mode === 'start' ? 'In' : 'Out'} ${formatTimecode(snapped.time)}`,
      });
    }
  };

  const handleRulerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    setSkimTime(null);
    beginClipDrag(e, 'head');
  };

  const handleClipDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    const handle = target.dataset.handle;
    setClipSelected(true);
    if (selectedTextIdx >= 0) useEditorStore.getState().setSelectedText(-1);
    if (handle === 'in') return beginClipDrag(e, 'start');
    if (handle === 'out') return beginClipDrag(e, 'end');
    if (handle === 'slip') return beginClipDrag(e, 'slip');
    if (handle === 'fadeIn') return beginClipDrag(e, 'fadeIn');
    if (handle === 'fadeOut') return beginClipDrag(e, 'fadeOut');
    if (handle === 'videoFadeIn') return beginClipDrag(e, 'videoFadeIn');
    if (handle === 'videoFadeOut') return beginClipDrag(e, 'videoFadeOut');
    if (tool === 'blade' && e.button === 0 && !busy) {
      e.stopPropagation();
      const rawT = timeAt(e.clientX);
      const bypass = e.altKey || !prefs.snapGuides;
      const snapped = bypass
        ? { time: rawT }
        : snapTime(rawT, getSnapTargets({ includeTrim: false }), snapThresholdSec());
      if (useEditorStore.getState().splitClipAt(snapped.time)) {
        playback.scheduleSave();
        setBladeTime(null);
      }
      return;
    }
    const clickT = timeAt(e.clientX);
    const hitIdx = clipSegs.findIndex((s) => clickT >= s.start && clickT <= s.end);
    setSelectedSegIdx(hitIdx);
    if (e.altKey) return beginClipDrag(e, 'slip');
    return beginClipDrag(e, 'head');
  };

  const handleClipMove = (e: React.PointerEvent) => {
    const drag = clipDragRef.current;
    if (!drag) return;
    if (Math.abs(e.clientX - drag.startX) > 2) drag.moved = true;
    const rawT = timeAt(e.clientX);
    const bypass = e.altKey || !prefs.snapGuides;
    const thresh = bypass ? 0 : snapThresholdSec();

    if (drag.mode === 'head') {
      const snapped = snapTime(rawT, getSnapTargets({ includePlayhead: false }), thresh);
      const snappedT = snapped.target ? snapped.time : toFrame(rawT, fps);
      playback.seek(snappedT);
      setSnapGuide(snapped.target ? { time: snapped.target.time, kind: snapped.target.kind } : null);
      setHud({ time: snappedT, label: formatTimecode(snappedT) });
      return;
    }

    if (drag.mode === 'start' || drag.mode === 'end') {
      const snapped = snapTime(rawT, getSnapTargets({ includeTrim: false }), thresh);
      const snappedT = snapped.target ? snapped.time : toFrame(rawT, fps);
      playback.setEdge(drag.mode, snappedT, true, false);
      const latest = useEditorStore.getState().edit!;
      const delta =
        drag.mode === 'start' ? latest.start - drag.origStart : latest.end - drag.origEnd;
      const curEdge = drag.mode === 'start' ? latest.start : latest.end;
      setSnapGuide(snapped.target ? { time: snapped.target.time, kind: snapped.target.kind } : null);
      setHud({
        time: curEdge,
        label: `${drag.mode === 'start' ? 'In' : 'Out'} ${formatTimecode(curEdge)} (${formatDelta(delta)})`,
      });
      return;
    }

    if (drag.mode === 'slip') {
      const deltaSec = ((e.clientX - drag.startX) / innerTrackWidth()) * duration;
      const res = slipWindow(
        drag.origStart,
        drag.origEnd,
        deltaSec,
        duration,
        getSnapTargets({ includeTrim: false }),
        prefs.snapGuides ? snapThresholdSec() : 0,
      );
      playback.setWindow(res.start, res.end, false);
      setSnapGuide(res.target ? { time: res.target.time, kind: res.target.kind } : null);
      setHud({
        time: (res.start + res.end) / 2,
        label: `${formatTimecode(res.start)} → ${formatTimecode(res.end)} (${formatDelta(res.start - drag.origStart)})`,
      });
      return;
    }

    if (drag.mode === 'fadeIn') {
      const sec = clamp((rawT - edit.start) / edit.speed, 0, outLength(edit));
      playback.setFade('fadeIn', sec, false);
      setHud({
        time: clamp(edit.start + sec * edit.speed, edit.start, edit.end),
        label: `Fade in ${sec.toFixed(1)}s`,
      });
      return;
    }

    if (drag.mode === 'fadeOut') {
      const sec = clamp((edit.end - rawT) / edit.speed, 0, outLength(edit));
      playback.setFade('fadeOut', sec, false);
      setHud({
        time: clamp(edit.end - sec * edit.speed, edit.start, edit.end),
        label: `Audio fade out ${sec.toFixed(1)}s`,
      });
      return;
    }

    if (drag.mode === 'videoFadeIn') {
      const sec = clamp((rawT - edit.start) / edit.speed, 0, outLength(edit));
      playback.setFade('videoFadeIn', sec, false);
      setHud({
        time: clamp(edit.start + sec * edit.speed, edit.start, edit.end),
        label: `Video fade in ${sec.toFixed(1)}s`,
      });
      return;
    }

    if (drag.mode === 'videoFadeOut') {
      const sec = clamp((edit.end - rawT) / edit.speed, 0, outLength(edit));
      playback.setFade('videoFadeOut', sec, false);
      setHud({
        time: clamp(edit.end - sec * edit.speed, edit.start, edit.end),
        label: `Video fade out ${sec.toFixed(1)}s`,
      });
    }
  };

  const handleClipUp = () => {
    const drag = clipDragRef.current;
    clipDragRef.current = null;
    setSnapGuide(null);
    setHud(null);
    if (!drag) return;
    if (drag.mode !== 'head' && drag.moved) {
      useEditorStore.getState().pushHistory(drag.before);
      playback.scheduleSave();
    }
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

    if (tool === 'blade' && mode === 'move') {
      const absT = timeAt(e.clientX);
      const bypass = e.altKey || !prefs.snapGuides;
      const snapped = bypass
        ? { time: absT, target: null }
        : snapTime(absT, getSnapTargets({ excludeTextIdx: idx }), snapThresholdSec());
      const rel = (snapped.time - edit.start) / edit.speed;
      const maxRel = Math.max(0.2, (duration - edit.start) / edit.speed);
      if (useEditorStore.getState().splitTextAt(idx, rel, maxRel)) {
        playback.scheduleSave();
        setBladeTime(null);
      }
      return;
    }

    const maxRel = Math.max(0.2, (edit.end - edit.start) / edit.speed);
    const origFrom = item.from ?? 0;
    const origTo = item.to == null ? maxRel : Math.max(origFrom + 0.1, item.to);
    setClipSelected(false);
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
    if (!drag) return;
    const dxSec = ((e.clientX - drag.startX) / innerTrackWidth()) * duration;
    const dRel = dxSec / edit.speed;
    if (!drag.moved && Math.abs(e.clientX - drag.startX) <= 2) return;
    drag.moved = true;

    const maxRel = Math.max(0.2, (duration - edit.start) / edit.speed);
    const minLen = 0.2;
    const bypass = e.altKey || !prefs.snapGuides;
    const threshRel = bypass ? 0 : snapThresholdSec() / edit.speed;
    const relTargets = getSnapTargets({ excludeTextIdx: drag.idx }).map((t) => ({
      ...t,
      time: (t.time - edit.start) / edit.speed,
    }));

    let nextFrom = drag.origFrom;
    let nextTo = drag.origTo;
    let hitTarget: TimelineSnapTarget | null = null;

    if (drag.mode === 'move') {
      const len = drag.origTo - drag.origFrom;
      const res = snapRange(drag.origFrom + dRel, len, 0, maxRel, relTargets, threshRel);
      nextFrom = res.from;
      nextTo = res.from + len;
      hitTarget = res.target;
    } else if (drag.mode === 'from') {
      const rawFrom = clamp(drag.origFrom + dRel, 0, drag.origTo - minLen);
      const res = snapTime(rawFrom, relTargets, threshRel);
      nextFrom = clamp(res.time, 0, drag.origTo - minLen);
      hitTarget = Math.abs(nextFrom - res.time) < 0.005 ? res.target : null;
    } else {
      const rawTo = clamp(drag.origTo + dRel, drag.origFrom + minLen, maxRel);
      const res = snapTime(rawTo, relTargets, threshRel);
      nextTo = clamp(res.time, drag.origFrom + minLen, maxRel);
      hitTarget = Math.abs(nextTo - res.time) < 0.005 ? res.target : null;
    }

    const rFrom = toMs(nextFrom);
    const rTo = toMs(nextTo);
    const atEnd = Math.abs(edit.start + rTo * edit.speed - edit.end) < 0.5 / fps;
    useEditorStore.getState().updateText(drag.idx, {
      from: rFrom,
      to: atEnd || (drag.mode === 'from' && drag.toEnd) ? null : rTo,
    });

    if (hitTarget) {
      setSnapGuide({
        time: clamp(edit.start + hitTarget.time * edit.speed, 0, duration),
        kind: hitTarget.kind,
      });
    } else {
      setSnapGuide(null);
    }
    const midAbs = clamp(edit.start + ((rFrom + rTo) / 2) * edit.speed, 0, duration);
    const hudAbs =
      drag.mode === 'from'
        ? clamp(edit.start + rFrom * edit.speed, 0, duration)
        : drag.mode === 'to'
          ? clamp(edit.start + rTo * edit.speed, 0, duration)
          : midAbs;
    setHud({
      time: hudAbs,
      label: `${formatTimecode(rFrom)} → ${formatTimecode(rTo)} (${(rTo - rFrom).toFixed(1)}s)`,
    });
  };

  const endTextDrag = () => {
    const drag = textDragRef.current;
    if (!drag) return;
    textDragRef.current = null;
    setSnapGuide(null);
    setHud(null);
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

  const openClipMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (busy) return;
    const clickT = timeAt(e.clientX);
    const relClick = Math.max(0, (clickT - edit.start) / edit.speed);
    const segIdx = clipSegs.findIndex((s) => clickT >= s.start && clickT <= s.end);
    const canSplitAtClick = Boolean(splitSegmentsAt(clipSegs, clickT, 0.25));
    const items: TimelineMenuEntry[] = [
      {
        label: 'Split clip here',
        icon: <Scissors size={12} strokeWidth={2} />,
        shortcut: 'Ctrl+B',
        disabled: !canSplitAtClick,
        onSelect: () => {
          if (useEditorStore.getState().splitClipAt(clickT)) {
            setClipSelected(true);
            playback.scheduleSave();
          }
        },
      },
      ...(clipSegs.length > 1 && segIdx >= 0
        ? ([
            {
              label: 'Merge with next segment',
              icon: <SplitSquareHorizontal size={12} strokeWidth={2} />,
              disabled: segIdx >= clipSegs.length - 1,
              onSelect: () => {
                if (useEditorStore.getState().mergeClipSegment(segIdx)) {
                  setSelectedSegIdx(-1);
                  playback.scheduleSave();
                }
              },
            },
            {
              label: 'Delete segment',
              icon: <Trash2 size={12} strokeWidth={2} />,
              shortcut: 'Del',
              danger: true,
              onSelect: () => {
                if (useEditorStore.getState().deleteClipSegment(segIdx)) {
                  setSelectedSegIdx(-1);
                  playback.scheduleSave();
                }
              },
            },
          ] as TimelineMenuEntry[])
        : []),
      { type: 'sep' },
      {
        label: 'Set In point here',
        icon: <ArrowRightToLine size={12} strokeWidth={2} />,
        shortcut: 'I',
        onSelect: () => {
          playback.setEdge('start', clickT, false, true);
          playback.scheduleSave();
        },
      },
      {
        label: 'Set Out point here',
        icon: <ArrowLeftToLine size={12} strokeWidth={2} />,
        shortcut: 'O',
        onSelect: () => {
          playback.setEdge('end', clickT, false, true);
          playback.scheduleSave();
        },
      },
      {
        label: 'Reset trim & cuts',
        shortcut: 'Alt+X',
        icon: <RotateCcw size={12} strokeWidth={2} />,
        disabled:
          clipSegs.length <= 1 && edit.start <= 0.01 && edit.end >= duration - 0.01,
        onSelect: () => {
          useEditorStore.getState().resetClipCuts();
          setSelectedSegIdx(-1);
          playback.scheduleSave();
        },
      },
      { type: 'sep' },
      {
        label: 'Pick loudest 15 s',
        icon: <AudioWaveform size={12} strokeWidth={2} />,
        onSelect: () => playback.pickBest(15),
      },
      {
        label: 'Pick loudest 30 s',
        icon: <AudioWaveform size={12} strokeWidth={2} />,
        onSelect: () => playback.pickBest(30),
      },
      { type: 'sep' },
      {
        label: 'Add text at playhead',
        icon: <Plus size={12} strokeWidth={2.25} />,
        onSelect: () => {
          const idx = useEditorStore.getState().addText('', relClick);
          playback.scheduleSave();
          if (idx >= 0) useEditorStore.getState().setEditingText(idx);
        },
      },
    ];
    setMenu({ x: e.clientX, y: e.clientY, items });
  };

  const openTextMenu = (e: React.MouseEvent, idx: number) => {
    e.preventDefault();
    e.stopPropagation();
    if (busy) return;
    const item = edit.texts[idx];
    if (!item) return;
    useEditorStore.getState().setSelectedText(idx);
    const maxRel = Math.max(0.2, (duration - edit.start) / edit.speed);
    const relPlayhead = (currentTime - edit.start) / edit.speed;
    const relClick = (timeAt(e.clientX) - edit.start) / edit.speed;
    const splitTarget = splitTextLayerTiming(item.from, item.to, relPlayhead, maxRel)
      ? relPlayhead
      : relClick;
    const canSplit = Boolean(splitTextLayerTiming(item.from, item.to, splitTarget, maxRel));

    const items: TimelineMenuEntry[] = [
      {
        label: 'Edit text',
        icon: <Pencil size={12} strokeWidth={2} />,
        onSelect: () => useEditorStore.getState().setEditingText(idx),
      },
      {
        label: 'Split here',
        icon: <Scissors size={12} strokeWidth={2} />,
        shortcut: 'Ctrl+B',
        disabled: !canSplit,
        onSelect: () => {
          if (useEditorStore.getState().splitTextAt(idx, splitTarget, maxRel)) {
            playback.scheduleSave();
          }
        },
      },
      { type: 'sep' },
      {
        label: 'Trim start to playhead',
        icon: <ArrowRightToLine size={12} strokeWidth={2} />,
        shortcut: '[',
        disabled: relPlayhead >= (item.to ?? maxRel) - 0.15,
        onSelect: () => {
          useEditorStore.getState().updateText(idx, { from: Math.max(0, Math.round(relPlayhead * 100) / 100) }, true);
          playback.scheduleSave();
        },
      },
      {
        label: 'Trim end to playhead',
        icon: <ArrowLeftToLine size={12} strokeWidth={2} />,
        shortcut: ']',
        disabled: relPlayhead <= (item.from ?? 0) + 0.15,
        onSelect: () => {
          useEditorStore.getState().updateText(idx, { to: Math.max((item.from ?? 0) + 0.2, Math.round(relPlayhead * 100) / 100) }, true);
          playback.scheduleSave();
        },
      },
      { type: 'sep' },
      {
        label: 'Duplicate',
        icon: <Copy size={12} strokeWidth={2} />,
        shortcut: 'Ctrl+D',
        onSelect: () => {
          useEditorStore.getState().duplicateText(idx);
          playback.scheduleSave();
        },
      },
      {
        label: 'Move layer up',
        icon: <ArrowUp size={12} strokeWidth={2} />,
        disabled: idx >= edit.texts.length - 1,
        onSelect: () => {
          useEditorStore.getState().moveText(idx, 1);
          playback.scheduleSave();
        },
      },
      {
        label: 'Move layer down',
        icon: <ArrowDown size={12} strokeWidth={2} />,
        disabled: idx <= 0,
        onSelect: () => {
          useEditorStore.getState().moveText(idx, -1);
          playback.scheduleSave();
        },
      },
      { type: 'sep' },
      {
        label: 'Delete',
        icon: <Trash2 size={12} strokeWidth={2} />,
        shortcut: 'Del',
        danger: true,
        onSelect: () => {
          useEditorStore.getState().deleteText(idx);
          playback.scheduleSave();
        },
      },
    ];
    setMenu({ x: e.clientX, y: e.clientY, items });
  };

  const startTrackHeaderPointerDown = (
    e: React.PointerEvent<HTMLButtonElement>,
    fromIdx: number,
  ) => {
    if (e.button !== 0 || busy || !edit) return;
    const item = edit.texts[fromIdx];
    if (!item) return;

    const startY = e.clientY;
    const heights = edit.texts.map((_, idx) => getTextH(idx));
    const draggedH = heights[fromIdx];
    const tops: number[] = [];
    let acc = 0;
    for (const h of heights) {
      tops.push(acc);
      acc += h;
    }
    const totalH = acc;
    const minDy = -tops[fromIdx];
    const maxDy = totalH - (tops[fromIdx] + draggedH);

    let moved = false;
    let latestTarget = fromIdx;

    const computeTarget = (dy: number) => {
      const center = tops[fromIdx] + draggedH / 2 + dy;
      let count = 0;
      for (let i = 0; i < heights.length; i++) {
        if (i === fromIdx) continue;
        if (tops[i] + heights[i] / 2 < center) count++;
      }
      return clamp(count, 0, heights.length - 1);
    };

    const onMove = (ev: PointerEvent) => {
      const rawDy = ev.clientY - startY;
      if (!moved && Math.abs(rawDy) < 4) return;
      moved = true;
      const dy = clamp(rawDy, minDy, maxDy);
      latestTarget = computeTarget(dy);
      setTrackDrag({ fromIdx, targetIdx: latestTarget, dy, draggedH });
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      setTrackDrag(null);
      if (moved) {
        if (latestTarget !== fromIdx) {
          useEditorStore.getState().reorderText(fromIdx, latestTarget);
          playback.scheduleSave();
        }
      } else {
        setClipSelected(false);
        useEditorStore.getState().setSelectedText(fromIdx);
        const rel = (useEditorStore.getState().currentTime - edit.start) / edit.speed;
        if (rel < (item.from ?? 0) || (item.to != null && rel >= item.to)) {
          playback.seek(edit.start + (item.from ?? 0) * edit.speed + 0.05);
        }
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const trackRowShiftStyle = (idx: number, isHeader: boolean): React.CSSProperties | undefined => {
    if (!trackDrag) return undefined;
    const { fromIdx, targetIdx, dy, draggedH } = trackDrag;
    if (idx === fromIdx) {
      return {
        transform: isHeader ? `translateY(${dy}px) scale(1.03)` : `translateY(${dy}px)`,
        zIndex: isHeader ? 30 : 12,
        transition: 'none',
      };
    }
    let shift = 0;
    if (fromIdx < targetIdx && idx > fromIdx && idx <= targetIdx) shift = -draggedH;
    else if (fromIdx > targetIdx && idx >= targetIdx && idx < fromIdx) shift = draggedH;
    return {
      transform: `translateY(${shift}px)`,
      transition: 'transform 160ms cubic-bezier(0.22, 1, 0.36, 1)',
    };
  };

  const deselectOnEmpty = (e: React.PointerEvent<HTMLElement>) => {
    if (e.target === e.currentTarget) {
      if (selectedTextIdx >= 0) useEditorStore.getState().setSelectedText(-1);
      if (clipSelected) setClipSelected(false);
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

  const fadeInAbs = clamp(edit.fadeIn * edit.speed, 0, edit.end - edit.start);
  const fadeOutAbs = clamp(edit.fadeOut * edit.speed, 0, edit.end - edit.start);
  const fadeInPct = (fadeInAbs / duration) * 100;
  const fadeOutPct = (fadeOutAbs / duration) * 100;
  const vFadeIn = edit.videoFadeIn ?? 0;
  const vFadeOut = edit.videoFadeOut ?? 0;
  const vFadeInAbs = clamp(vFadeIn * edit.speed, 0, edit.end - edit.start);
  const vFadeOutAbs = clamp(vFadeOut * edit.speed, 0, edit.end - edit.start);
  const vFadeInPct = (vFadeInAbs / duration) * 100;
  const vFadeOutPct = (vFadeOutAbs / duration) * 100;
  const trimStartPctN = (edit.start / duration) * 100;
  const trimEndPctN = (edit.end / duration) * 100;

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
            128,
            440,
            true,
            setDockHeight,
            (v) => writeStorage('timelineDockH', String(v)),
          )
        }
      />
      <div className={styles.toolbar}>
        <ButtonGroup>
          <Tooltip label="Jump to trim start (Home)" side="top">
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
          <Tooltip label="Previous frame (Left)" side="top">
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
          <Tooltip label="Play or pause (Space · J/K/L shuttle)" side="top">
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
          <Tooltip label="Next frame (Right)" side="top">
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
          <Tooltip label="Jump to trim end (End)" side="top">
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

        <div className={styles.timeWrap}>
          <span className={styles.time}>
            {fine(now)} <span className={styles.dur}>/ {fine(total)}</span>
          </span>
        </div>
        {shuttleRate !== 1 && (
          <span className={styles.shuttleBadge} aria-label={`Shuttle speed ${shuttleRate}x`}>
            {shuttleRate < 0 ? `−${Math.abs(shuttleRate)}×` : `${shuttleRate}×`}
          </span>
        )}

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

        <ButtonGroup>
          <Tooltip label="Selection tool (A)" side="top">
            <button
              type="button"
              className={`${styles.iconBtn} ${tool === 'select' ? 'on' : ''}`}
              aria-label="Selection tool"
              aria-pressed={tool === 'select'}
              disabled={busy}
              onClick={() => {
                setTool('select');
                setBladeTime(null);
              }}
            >
              <MousePointer2 size={13} strokeWidth={2} aria-hidden="true" />
            </button>
          </Tooltip>
          <Tooltip label="Blade tool — click video clip or text bars to split (B)" side="top">
            <button
              type="button"
              className={`${styles.iconBtn} ${tool === 'blade' ? 'on' : ''}`}
              aria-label="Blade tool"
              aria-pressed={tool === 'blade'}
              disabled={busy}
              onClick={() => setTool((prev) => (prev === 'blade' ? 'select' : 'blade'))}
            >
              <Scissors size={13} strokeWidth={2} aria-hidden="true" />
            </button>
          </Tooltip>
          <Tooltip label="Split clip or text at playhead (Ctrl+B)" side="top">
            <button
              type="button"
              className={styles.iconBtn}
              aria-label="Split at playhead"
              disabled={busy || !canSplitAnyAtPlayhead}
              onClick={handleSplitAtPlayhead}
            >
              <SplitSquareHorizontal size={13} strokeWidth={2} aria-hidden="true" />
            </button>
          </Tooltip>
        </ButtonGroup>

        <Popover.Root open={beatMenuOpen} onOpenChange={setBeatMenuOpen}>
          <Tooltip label="Tempo, beat snap & auto-pick clip" side="top">
            <Popover.Trigger asChild>
              <button
                type="button"
                className={`${styles.beatBtn} ${edit.snap ? 'on' : ''}`}
                disabled={busy}
                aria-label="Beat and clip options"
              >
                <AudioWaveform size={13} strokeWidth={2.2} aria-hidden="true" />
                <span>{edit.bpm ? `${Math.round(edit.bpm)}` : 'BPM'}</span>
              </button>
            </Popover.Trigger>
          </Tooltip>
          <Popover.Portal>
            <Popover.Content
              className={styles.beatPopover}
              side="top"
              align="start"
              sideOffset={6}
              collisionPadding={8}
            >
              <div className={styles.popHeader}>Beat &amp; auto-trim</div>
              <label className={styles.popRow}>
                <span>Tempo (BPM)</span>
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
              <label className={`check ${styles.popCheck}`}>
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={edit.snap}
                  onChange={(e) => {
                    useEditorStore.getState().patchEdit({ snap: e.target.checked });
                    playback.scheduleSave();
                  }}
                />
                Show &amp; snap to beat grid
              </label>
              <div className={styles.popSep} />
              <div className={styles.popActions}>
                <button
                  type="button"
                  className={styles.popActionBtn}
                  disabled={busy}
                  onClick={() => {
                    playback.pickBest(15);
                    setBeatMenuOpen(false);
                  }}
                >
                  <AudioWaveform size={13} strokeWidth={2} aria-hidden="true" />
                  Loudest 15 s
                </button>
                <button
                  type="button"
                  className={styles.popActionBtn}
                  disabled={busy}
                  onClick={() => {
                    playback.pickBest(30);
                    setBeatMenuOpen(false);
                  }}
                >
                  <AudioWaveform size={13} strokeWidth={2} aria-hidden="true" />
                  Loudest 30 s
                </button>
              </div>
              <button
                type="button"
                className={styles.popResetBtn}
                disabled={busy || (edit.start <= 0.01 && edit.end >= duration - 0.01)}
                onClick={() => {
                  playback.setWindow(0, duration, true);
                  setBeatMenuOpen(false);
                }}
              >
                <RotateCcw size={12} strokeWidth={2} aria-hidden="true" />
                Reset trim to full clip
              </button>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>

        <span className="grow" />

        <ButtonGroup className={styles.zoomGroup}>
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
          <Tooltip label="Zoom to fit (Shift+Z or Ctrl+0)" side="top">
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
          <Tooltip label="Fit entire clip (Shift+Z)" side="top">
            <button
              type="button"
              className={styles.iconBtn}
              aria-label="Fit timeline to clip"
              disabled={busy || zoom === 1}
              onClick={() => applyZoom(1)}
            >
              <Maximize2 size={12} strokeWidth={2} aria-hidden="true" />
            </button>
          </Tooltip>
        </ButtonGroup>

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
          <Tooltip label="Snap to edges, texts and the playhead (N, hold Alt to skip)" side="top">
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

      <div ref={rulerRowRef} className={styles.rulerRow}>
        <div className={styles.labelRuler}>
          <Tooltip label="Add text layer at playhead" side="right">
            <button
              type="button"
              className={styles.addTrackBtn}
              aria-label="Add text track"
              disabled={busy}
              onClick={() => {
                const rel = Math.max(0, (currentTime - edit.start) / edit.speed);
                const idx = useEditorStore.getState().addText('', rel);
                playback.scheduleSave();
                if (idx >= 0) useEditorStore.getState().setEditingText(idx);
              }}
            >
              <Plus size={12} strokeWidth={2.5} aria-hidden="true" />
            </button>
          </Tooltip>
        </div>

        <div ref={rulerScrollRef} className={styles.rulerScroll}>
          <div
            className={styles.rulerInner}
            style={{ width: zoom === 1 ? '100%' : `${zoom * 100}%` }}
          >
            <div
              className={styles.ruler}
              onPointerDown={handleRulerDown}
              onPointerMove={(e) => {
                handleClipMove(e);
                if (!clipDragRef.current) setSkimTime(timeAt(e.clientX));
              }}
              onPointerLeave={() => setSkimTime(null)}
              onPointerUp={handleClipUp}
              onPointerCancel={handleClipUp}
              onDoubleClick={() => applyZoom(1)}
              onContextMenu={openClipMenu}
            >
              <div
                className={styles.rulerActiveRange}
                style={{ left: startPct, width: trimLenPct }}
              />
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

            <div className={styles.rulerOverlay}>
              {skimTime !== null && !clipDragRef.current && !textDragRef.current && (
                <div
                  className={`${styles.hud} ${styles.hudSkim}`}
                  style={{ left: `${clamp((skimTime / duration) * 100, 4, 96)}%` }}
                >
                  {formatTimecode(skimTime)}
                </div>
              )}

              {bladeTime !== null && tool === 'blade' && (
                <div
                  className={`${styles.hud} ${styles.hudBlade}`}
                  style={{ left: `${clamp((bladeTime / duration) * 100, 4, 96)}%` }}
                >
                  Split {formatTimecode(bladeTime)}
                </div>
              )}

              {hud && (
                <div
                  className={styles.hud}
                  style={{ left: `${clamp((hud.time / duration) * 100, 6, 94)}%` }}
                >
                  {hud.label}
                </div>
              )}

              <div className={styles.playheadCapWrap} style={{ left: headPct }}>
                <div
                  className={styles.playheadCap}
                  onPointerDown={(e) => beginClipDrag(e, 'head')}
                  onPointerMove={handleClipMove}
                  onPointerUp={handleClipUp}
                  onPointerCancel={handleClipUp}
                />
              </div>
            </div>
          </div>
        </div>
      </div>

      <div ref={bodyRef} className={styles.body} onPointerDown={deselectOnEmpty}>
        <div className={styles.labels} onPointerDown={deselectOnEmpty}>
          <div
            className={`${styles.labelClip} ${clipSelected ? styles.labelClipSel : ''}`}
            style={{ height: clipHeight }}
            onPointerDown={() => {
              setClipSelected(true);
              if (selectedTextIdx >= 0) useEditorStore.getState().setSelectedText(-1);
            }}
          >
            <span className={styles.labelClipRow}>
              <Film size={12} strokeWidth={2} aria-hidden="true" />
              Clip
            </span>
            {clipHeight >= 52 && (
              <span className={styles.labelClipMeta}>{total.toFixed(1)}s</span>
            )}
            <div
              className={styles.trackResizer}
              aria-label="Resize clip track height"
              onPointerDown={(e) =>
                startVerticalResize(
                  e,
                  clipHeight,
                  42,
                  180,
                  false,
                  setClipHeight,
                  (v) => writeStorage('timelineClipH', String(v)),
                )
              }
            />
          </div>
          {edit.texts.length > 0 && (
            <div className={styles.labelTextWrap} onPointerDown={deselectOnEmpty}>
              {edit.texts.map((item, i) => {
                const isSel = i === selectedTextIdx;
                const isDragging = trackDrag?.fromIdx === i;
                const preview = (item.text || '').replace(/\s+/g, ' ').trim();
                return (
                  <div
                    key={i}
                    className={styles.labelTextSlot}
                    style={{ height: getTextH(i), ...trackRowShiftStyle(i, true) }}
                  >
                    <button
                      type="button"
                      className={`${styles.labelText} ${isSel ? styles.labelTextSel : ''} ${isDragging ? styles.labelTextDragging : ''}`}
                      title={preview ? `T${i + 1}: ${preview}` : `T${i + 1} (drag to reorder)`}
                      onPointerDown={(e) => startTrackHeaderPointerDown(e, i)}
                      onDoubleClick={() => {
                        useEditorStore.getState().setSelectedText(i);
                        useEditorStore.getState().setEditingText(i);
                      }}
                      onContextMenu={(e) => openTextMenu(e, i)}
                    >
                      <GripVertical size={13} strokeWidth={2.2} className={styles.gripIcon} aria-hidden="true" />
                      <span className={styles.serifTrack}>
                        T<span className={styles.serifNum}>{i + 1}</span>
                      </span>
                    </button>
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
        </div>

        <div
          ref={lanesScrollRef}
          className={`${styles.lanesScroll} ${panning ? styles.panning : ''} ${tool === 'blade' ? styles.bladeMode : ''}`}
          onScroll={(e) => {
            const left = e.currentTarget.scrollLeft;
            if (rulerScrollRef.current && rulerScrollRef.current.scrollLeft !== left) {
              rulerScrollRef.current.scrollLeft = left;
            }
            if (lastScrollRef.current !== left) {
              lastScrollRef.current = left;
              scheduleWaveRedraw();
            }
          }}
          onPointerDown={deselectOnEmpty}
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
            onPointerDown={deselectOnEmpty}
          >

            <div className={styles.clipOuter} style={{ height: clipHeight }}>
              <div
                className={styles.clipTrack}
                style={{ height: clipHeight }}
                onPointerDown={handleClipDown}
                onPointerMove={(e) => {
                  handleClipMove(e);
                  if (tool === 'blade' && !clipDragRef.current) {
                    const rawT = timeAt(e.clientX);
                    const bypass = e.altKey || !prefs.snapGuides;
                    const snapped = bypass
                      ? { time: rawT }
                      : snapTime(rawT, getSnapTargets({ includeTrim: false }), snapThresholdSec());
                    setBladeTime(snapped.time);
                  }
                }}
                onPointerLeave={() => {
                  if (tool === 'blade') setBladeTime(null);
                }}
                onPointerUp={handleClipUp}
                onPointerCancel={handleClipUp}
                onDoubleClick={(e) => {
                  const handle = (e.target as HTMLElement).dataset.handle;
                  if (handle === 'in') playback.setEdge('start', 0, true, true);
                  else if (handle === 'out') playback.setEdge('end', duration, true, true);
                  else if (handle === 'fadeIn') playback.setFade('fadeIn', 0, true);
                  else if (handle === 'fadeOut') playback.setFade('fadeOut', 0, true);
                  else if (handle === 'videoFadeIn') playback.setFade('videoFadeIn', 0, true);
                  else if (handle === 'videoFadeOut') playback.setFade('videoFadeOut', 0, true);
                }}
                onContextMenu={openClipMenu}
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

                {beatLines.length > 0 && (
                  <div className={styles.beatGrid} aria-hidden="true">
                    {beatLines.map((bt) => (
                      <span
                        key={bt}
                        className={styles.beatTick}
                        style={{ left: `${(bt / duration) * 100}%` }}
                      />
                    ))}
                  </div>
                )}

                {media.cuts && media.cuts.length > 1 &&
                  media.cuts.slice(1).map((c, idx) => (
                    <Tooltip key={`${c.t}-${idx}`} label={`Scene cut at ${formatTimecode(c.t)}`} side="top">
                      <button
                        type="button"
                        className={styles.cutMarker}
                        style={{ left: `${(c.t / duration) * 100}%` }}
                        aria-label={`Jump to cut at ${formatTimecode(c.t)}`}
                        onPointerDown={(e) => {
                          e.stopPropagation();
                          playback.seek(c.t);
                        }}
                      />
                    </Tooltip>
                  ))}

                {(fadeInPct > 0.05 || fadeOutPct > 0.05 || vFadeInPct > 0.05 || vFadeOutPct > 0.05) && (
                  <svg
                    className={styles.fadeSvg}
                    viewBox="0 0 100 100"
                    preserveAspectRatio="none"
                    aria-hidden="true"
                  >
                    {vFadeInPct > 0.05 && (
                      <>
                        <polygon
                          points={`${trimStartPctN},0 ${trimStartPctN + vFadeInPct},0 ${trimStartPctN + vFadeInPct},6 ${trimStartPctN},44`}
                          fill="rgba(0, 0, 0, 0.56)"
                        />
                        <line
                          x1={trimStartPctN}
                          y1={44}
                          x2={trimStartPctN + vFadeInPct}
                          y2={6}
                          stroke="#d4f94e"
                          strokeWidth="1.5"
                          vectorEffect="non-scaling-stroke"
                        />
                      </>
                    )}
                    {vFadeOutPct > 0.05 && (
                      <>
                        <polygon
                          points={`${trimEndPctN},0 ${trimEndPctN - vFadeOutPct},0 ${trimEndPctN - vFadeOutPct},6 ${trimEndPctN},44`}
                          fill="rgba(0, 0, 0, 0.56)"
                        />
                        <line
                          x1={trimEndPctN - vFadeOutPct}
                          y1={6}
                          x2={trimEndPctN}
                          y2={44}
                          stroke="#d4f94e"
                          strokeWidth="1.5"
                          vectorEffect="non-scaling-stroke"
                        />
                      </>
                    )}
                    {fadeInPct > 0.05 && (
                      <>
                        <polygon
                          points={`${trimStartPctN},44 ${trimStartPctN + fadeInPct},44 ${trimStartPctN},100`}
                          fill="rgba(16, 19, 15, 0.58)"
                        />
                        <line
                          x1={trimStartPctN}
                          y1={100}
                          x2={trimStartPctN + fadeInPct}
                          y2={44}
                          stroke="#5be0a8"
                          strokeWidth="1.5"
                          vectorEffect="non-scaling-stroke"
                        />
                      </>
                    )}
                    {fadeOutPct > 0.05 && (
                      <>
                        <polygon
                          points={`${trimEndPctN},44 ${trimEndPctN - fadeOutPct},44 ${trimEndPctN},100`}
                          fill="rgba(16, 19, 15, 0.58)"
                        />
                        <line
                          x1={trimEndPctN - fadeOutPct}
                          y1={44}
                          x2={trimEndPctN}
                          y2={100}
                          stroke="#5be0a8"
                          strokeWidth="1.5"
                          vectorEffect="non-scaling-stroke"
                        />
                      </>
                    )}
                  </svg>
                )}

                <div className={`${styles.shade} ${styles.shadeL}`} style={{ width: startPct }} />
                <div className={`${styles.shade} ${styles.shadeR}`} style={{ width: rightPct }} />
                {clipSegs.length > 1 &&
                  clipSegs.map((seg, idx) => {
                    const nextSeg = clipSegs[idx + 1];
                    const hasGap = Boolean(nextSeg && nextSeg.start > seg.end + 0.01);
                    const isJoinSeam = Boolean(nextSeg && !hasGap);
                    const segLeft = (seg.start / duration) * 100;
                    const segW = Math.max(0.2, ((seg.end - seg.start) / duration) * 100);
                    return (
                      <div key={`${seg.start}-${seg.end}-${idx}`}>
                        {clipSelected && selectedSegIdx === idx && (
                          <div
                            className={styles.segActiveBox}
                            style={{ left: `${segLeft}%`, width: `${segW}%` }}
                          />
                        )}
                        {hasGap && nextSeg && (
                          <div
                            className={styles.segGap}
                            style={{
                              left: `${(seg.end / duration) * 100}%`,
                              width: `${((nextSeg.start - seg.end) / duration) * 100}%`,
                            }}
                          />
                        )}
                        {isJoinSeam && (
                          <div
                            className={styles.segSeam}
                            style={{ left: `${(seg.end / duration) * 100}%` }}
                            title="Split cut (right-click to merge)"
                          />
                        )}
                      </div>
                    );
                  })}
                <div
                  className={`${styles.trimFrame} ${clipSelected ? styles.trimFrameSel : ''}`}
                  style={{ left: startPct, right: rightPct }}
                />

                <Tooltip label="Drag to slip trim window (Alt+drag clip)" side="top">
                  <div
                    data-handle="slip"
                    className={styles.slipRail}
                    style={{ left: startPct, width: trimLenPct }}
                    aria-label="Slide trim window"
                  />
                </Tooltip>

                <Tooltip label="Drag start edge (I or double-click to reset)" side="top">
                  <div
                    data-handle="in"
                    className={`${styles.handle} ${styles.handleIn} ${clipSelected ? styles.handleSel : ''}`}
                    style={{ left: `max(0px, calc(${startPct} - 8px))` }}
                    tabIndex={0}
                    role="slider"
                    aria-label="Trim start"
                    aria-valuenow={Math.round(edit.start * 10) / 10}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      playback.setEdge('start', 0, true, true);
                    }}
                    onKeyDown={(e) => {
                      const dir = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
                      if (dir && !busy) {
                        e.preventDefault();
                        const step = edit.snap && edit.bpm ? 60 / edit.bpm : e.shiftKey ? 0.5 : 1 / fps;
                        playback.setEdge('start', edit.start + dir * step, false, true);
                      }
                    }}
                  />
                </Tooltip>
                <Tooltip label="Drag end edge (O or double-click to reset)" side="top">
                  <div
                    data-handle="out"
                    className={`${styles.handle} ${styles.handleOut} ${clipSelected ? styles.handleSel : ''}`}
                    style={{ left: `min(calc(100% - 8px), ${endPct})` }}
                    tabIndex={0}
                    role="slider"
                    aria-label="Trim end"
                    aria-valuenow={Math.round(edit.end * 10) / 10}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      playback.setEdge('end', duration, true, true);
                    }}
                    onKeyDown={(e) => {
                      const dir = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
                      if (dir && !busy) {
                        e.preventDefault();
                        const step = edit.snap && edit.bpm ? 60 / edit.bpm : e.shiftKey ? 0.5 : 1 / fps;
                        playback.setEdge('end', edit.end + dir * step, false, true);
                      }
                    }}
                  />
                </Tooltip>

                <Tooltip label={`Video fade in: ${vFadeIn.toFixed(1)}s (drag or double-click to reset)`} side="top">
                  <div
                    data-handle="videoFadeIn"
                    className={styles.videoFadeHandle}
                    style={{
                      left: `clamp(6px, ${trimStartPctN + vFadeInPct}%, calc(100% - 6px))`,
                    }}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      playback.setFade('videoFadeIn', 0, true);
                    }}
                  />
                </Tooltip>
                <Tooltip label={`Video fade out: ${vFadeOut.toFixed(1)}s (drag or double-click to reset)`} side="top">
                  <div
                    data-handle="videoFadeOut"
                    className={styles.videoFadeHandle}
                    style={{
                      left: `clamp(6px, ${trimEndPctN - vFadeOutPct}%, calc(100% - 6px))`,
                    }}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      playback.setFade('videoFadeOut', 0, true);
                    }}
                  />
                </Tooltip>

                <Tooltip label={`Audio fade in: ${edit.fadeIn.toFixed(1)}s (drag or double-click to reset)`} side="top">
                  <div
                    data-handle="fadeIn"
                    className={styles.fadeHandle}
                    style={{
                      left: `clamp(6px, ${trimStartPctN + fadeInPct}%, calc(100% - 6px))`,
                    }}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      playback.setFade('fadeIn', 0, true);
                    }}
                  />
                </Tooltip>
                <Tooltip label={`Audio fade out: ${edit.fadeOut.toFixed(1)}s (drag or double-click to reset)`} side="top">
                  <div
                    data-handle="fadeOut"
                    className={styles.fadeHandle}
                    style={{
                      left: `clamp(6px, ${trimEndPctN - fadeOutPct}%, calc(100% - 6px))`,
                    }}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      playback.setFade('fadeOut', 0, true);
                    }}
                  />
                </Tooltip>
              </div>
            </div>

            {edit.texts.length > 0 ? (
              <div
                className={styles.textRows}
                onPointerDown={(e) => {
                  if (e.target === e.currentTarget && selectedTextIdx >= 0) {
                    useEditorStore.getState().setSelectedText(-1);
                  }
                }}
              >
                {edit.texts.map((item, i) => {
                  const absFrom = clamp(edit.start + (item.from ?? 0) * edit.speed, 0, duration);
                  const absTo =
                    item.to == null
                      ? clamp(edit.end, absFrom + 0.05, duration)
                      : clamp(edit.start + item.to * edit.speed, absFrom + 0.05, duration);
                  const leftPct = (absFrom / duration) * 100;
                  const widthPct = Math.max(0.8, ((absTo - absFrom) / duration) * 100);
                  const isSel = i === selectedTextIdx;
                  const label = (item.text || '').replace(/\s+/g, ' ').trim() || 'Empty text';
                  const durLabel = `${((absTo - absFrom) / edit.speed).toFixed(1)}s`;
                  const outRightPct =
                    absTo > edit.end
                      ? ((absTo - edit.end) / Math.max(0.001, absTo - absFrom)) * 100
                      : 0;

                  return (
                    <div
                      key={i}
                      className={`${styles.textLaneOuter} ${trackDrag?.fromIdx === i ? styles.textLaneDragging : ''}`}
                      style={{ height: getTextH(i), ...trackRowShiftStyle(i, false) }}
                    >
                      <div
                        className={styles.textLane}
                        onPointerDown={(e) => {
                          if (e.target === e.currentTarget && selectedTextIdx >= 0) {
                            useEditorStore.getState().setSelectedText(-1);
                          }
                        }}
                        onDoubleClick={(e) => {
                          if (e.target !== e.currentTarget || busy) return;
                          const rel = Math.max(0, (timeAt(e.clientX) - edit.start) / edit.speed);
                          const idx = useEditorStore.getState().addText('', rel);
                          playback.scheduleSave();
                          if (idx >= 0) useEditorStore.getState().setEditingText(idx);
                        }}
                      >
                        <div
                          className={`${styles.textBar} ${isSel ? styles.textBarSel : ''}`}
                          style={{
                            left: `${leftPct}%`,
                            width: `${Math.min(100 - leftPct, widthPct)}%`,
                          }}
                          onPointerDown={(e) => startTextDrag(e, i, 'move')}
                          onPointerMove={(e) => {
                            moveTextDrag(e);
                            if (tool === 'blade' && !textDragRef.current) {
                              const rawT = timeAt(e.clientX);
                              const bypass = e.altKey || !prefs.snapGuides;
                              const snapped = bypass
                                ? { time: rawT }
                                : snapTime(rawT, getSnapTargets({ excludeTextIdx: i }), snapThresholdSec());
                              setBladeTime(snapped.time);
                            }
                          }}
                          onPointerLeave={() => {
                            if (tool === 'blade') setBladeTime(null);
                          }}
                          onPointerUp={endTextDrag}
                          onPointerCancel={endTextDrag}
                          onDoubleClick={(e) => {
                            if (tool === 'blade') return;
                            e.stopPropagation();
                            useEditorStore.getState().setSelectedText(i);
                            useEditorStore.getState().setEditingText(i);
                          }}
                          onContextMenu={(e) => openTextMenu(e, i)}
                        >
                          {outRightPct > 0 && (
                            <div
                              className={styles.barOutShade}
                              style={{ right: 0, width: `${outRightPct}%` }}
                            />
                          )}
                          <div
                            className={`${styles.edge} ${styles.edgeL}`}
                            onPointerDown={(e) => startTextDrag(e, i, 'from')}
                            onPointerMove={moveTextDrag}
                            onPointerUp={endTextDrag}
                            onPointerCancel={endTextDrag}
                          />
                          <span
                            className={styles.barLabel}
                            style={{ fontFamily: `"${item.font || 'DM Sans'}", sans-serif` }}
                          >
                            {label}
                          </span>
                          {widthPct > 6 && <span className={styles.barDur}>{durLabel}</span>}
                          <div
                            className={`${styles.edge} ${styles.edgeR}`}
                            onPointerDown={(e) => startTextDrag(e, i, 'to')}
                            onPointerMove={moveTextDrag}
                            onPointerUp={endTextDrag}
                            onPointerCancel={endTextDrag}
                          />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div
                className={styles.emptyTextHint}
                onPointerDown={deselectOnEmpty}
                onDoubleClick={(e) => {
                  if (busy) return;
                  const rel = Math.max(0, (timeAt(e.clientX) - edit.start) / edit.speed);
                  const idx = useEditorStore.getState().addText('', rel);
                  playback.scheduleSave();
                  if (idx >= 0) useEditorStore.getState().setEditingText(idx);
                }}
              >
                Double-click here or click + to add a text layer
              </div>
            )}

            <div className={styles.overlayTrack}>
              {skimTime !== null && !clipDragRef.current && !textDragRef.current && (
                <div
                  className={styles.skimmerLine}
                  style={{ left: `${(clamp(skimTime, 0, duration) / duration) * 100}%` }}
                />
              )}

              {bladeTime !== null && tool === 'blade' && (
                <div
                  className={styles.bladeLine}
                  style={{ left: `${(clamp(bladeTime, 0, duration) / duration) * 100}%` }}
                />
              )}

              {snapGuide && (
                <div
                  className={`${styles.snapLine} ${styles[`snap_${snapGuide.kind}`]}`}
                  style={{ left: `${(clamp(snapGuide.time, 0, duration) / duration) * 100}%` }}
                />
              )}

              <div className={styles.playhead} style={{ left: headPct }} />
            </div>
          </div>
        </div>
      </div>

      {menu && (
        <TimelineMenu
          x={menu.x}
          y={menu.y}
          items={menu.items}
          onClose={() => setMenu(null)}
        />
      )}
    </section>
  );
}
