import { create } from 'zustand';
import {
  activeSegments,
  deleteSegmentAt,
  mergeSegmentsAt,
  splitSegmentsAt,
  splitTextLayerTiming,
} from '../engine/timeline';
import { clamp } from '../lib/format';
import type { ClipAudio, EditState, StripCut, StripMeta, TextLayer } from '../types/project';

const MAX_HISTORY = 60;

export function cloneEdit(edit: EditState): EditState {
  return JSON.parse(JSON.stringify(edit)) as EditState;
}

export interface OpenedMedia {
  id: string;
  created: number;
  duration: number;
  audio: ClipAudio;
  buffer: AudioBuffer;
  video: HTMLVideoElement;
  blob: Blob;
  url: string;
  own: { file: File; url: string; video: HTMLVideoElement } | null;
  art: ImageBitmap | null;
  strip: StripMeta | null;
  cuts: StripCut[] | null;
  voice: AudioBuffer | null;
  findingLine: boolean;
}

interface EditorState {
  media: OpenedMedia | null;
  edit: EditState | null;
  loading: boolean;
  busy: boolean;
  exportPct: number | null;
  exportEtaSec: number | null;
  exportResult: { file: string; id: string } | null;
  exportError: string;
  playing: boolean;
  shuttleRate: number;
  currentTime: number;
  selectedTextIdx: number;
  editingTextIdx: number;
  copiedStyle: Partial<TextLayer> | null;
  history: EditState[];
  redoStack: EditState[];

  open: (media: OpenedMedia, edit: EditState) => void;
  close: () => void;
  setLoading: (loading: boolean) => void;
  setBusy: (busy: boolean) => void;
  setExportPct: (pct: number | null) => void;
  setExportEtaSec: (sec: number | null) => void;
  setExportResult: (res: { file: string; id: string } | null) => void;
  setExportError: (err: string) => void;
  setPlaying: (playing: boolean) => void;
  setShuttleRate: (rate: number) => void;
  setCurrentTime: (t: number) => void;
  setSelectedText: (idx: number) => void;
  setEditingText: (idx: number) => void;
  setMediaPatch: (patch: Partial<OpenedMedia>) => void;

  pushHistory: (snapshot?: EditState) => void;
  undo: () => EditState | null;
  redo: () => EditState | null;

  patchEdit: (patch: Partial<EditState>, recordHistory?: boolean) => void;
  addText: (text?: string, fromRel?: number) => number;
  updateText: (idx: number, patch: Partial<TextLayer>, recordHistory?: boolean) => void;
  commitTextDrag: (idx: number, patch: Partial<TextLayer>, beforeSnapshot: EditState | null) => void;
  duplicateText: (idx: number) => void;
  splitTextAt: (idx: number, relTime: number, maxRel: number) => boolean;
  splitClipAt: (time: number) => boolean;
  deleteClipSegment: (idx: number) => boolean;
  mergeClipSegment: (idx: number) => boolean;
  resetClipCuts: () => void;
  deleteText: (idx: number) => void;
  moveText: (idx: number, dir: -1 | 1) => void;
  reorderText: (fromIdx: number, toIdx: number) => void;
  copyTextStyle: (idx: number) => void;
  pasteTextStyle: (idx: number) => void;
}

function appendHistory(history: EditState[], snap: EditState): EditState[] {
  const last = history[history.length - 1];
  if (last && JSON.stringify(last) === JSON.stringify(snap)) return history;
  const next = [...history, snap];
  if (next.length > MAX_HISTORY) next.shift();
  return next;
}

export const useEditorStore = create<EditorState>((set, get) => ({
  media: null,
  edit: null,
  loading: false,
  busy: false,
  exportPct: null,
  exportEtaSec: null,
  exportResult: null,
  exportError: '',
  playing: false,
  shuttleRate: 1,
  currentTime: 0,
  selectedTextIdx: -1,
  editingTextIdx: -1,
  copiedStyle: null,
  history: [],
  redoStack: [],

  open: (media, edit) =>
    set({
      media,
      edit,
      loading: false,
      busy: false,
      exportPct: null,
      exportEtaSec: null,
      exportResult: null,
      exportError: '',
      playing: false,
      shuttleRate: 1,
      currentTime: edit.start,
      selectedTextIdx: -1,
      editingTextIdx: -1,
      history: [],
      redoStack: [],
    }),

  close: () =>
    set({
      media: null,
      edit: null,
      loading: false,
      busy: false,
      exportPct: null,
      exportEtaSec: null,
      exportResult: null,
      exportError: '',
      playing: false,
      shuttleRate: 1,
      currentTime: 0,
      selectedTextIdx: -1,
      editingTextIdx: -1,
      history: [],
      redoStack: [],
    }),

  setLoading: (loading) => set({ loading }),
  setBusy: (busy) => set({ busy }),
  setExportPct: (exportPct) => set({ exportPct }),
  setExportEtaSec: (exportEtaSec) => set({ exportEtaSec }),
  setExportResult: (exportResult) => set({ exportResult }),
  setExportError: (exportError) => set({ exportError }),
  setPlaying: (playing) => set({ playing }),
  setShuttleRate: (shuttleRate) => set({ shuttleRate }),
  setCurrentTime: (currentTime) => set({ currentTime }),
  setSelectedText: (selectedTextIdx) => set({ selectedTextIdx }),
  setEditingText: (editingTextIdx) => set({ editingTextIdx }),
  setMediaPatch: (patch) =>
    set((s) => (s.media ? { media: { ...s.media, ...patch } } : {})),

  pushHistory: (snapshot) =>
    set((s) => {
      if (!s.edit) return {};
      const snap = cloneEdit(snapshot ?? s.edit);
      const history = appendHistory(s.history, snap);
      if (history === s.history) return {};
      return { history, redoStack: [] };
    }),

  undo: () => {
    const s = get();
    if (!s.edit || s.busy || s.history.length === 0) return null;
    const prev = s.history[s.history.length - 1];
    const nextHistory = s.history.slice(0, -1);
    const redoStack = [...s.redoStack, cloneEdit(s.edit)];
    set({
      edit: prev,
      history: nextHistory,
      redoStack,
      selectedTextIdx: Math.min(s.selectedTextIdx, prev.texts.length - 1),
      editingTextIdx: -1,
    });
    return prev;
  },

  redo: () => {
    const s = get();
    if (!s.edit || s.busy || s.redoStack.length === 0) return null;
    const next = s.redoStack[s.redoStack.length - 1];
    const nextRedo = s.redoStack.slice(0, -1);
    const history = [...s.history, cloneEdit(s.edit)];
    set({
      edit: next,
      history,
      redoStack: nextRedo,
      selectedTextIdx: Math.min(s.selectedTextIdx, next.texts.length - 1),
      editingTextIdx: -1,
    });
    return next;
  },

  patchEdit: (patch, recordHistory = false) =>
    set((s) => {
      if (!s.edit) return {};
      const history = recordHistory ? appendHistory(s.history, cloneEdit(s.edit)) : s.history;
      const redoStack = recordHistory ? [] : s.redoStack;
      return { edit: { ...s.edit, ...patch }, history, redoStack };
    }),

  addText: (text = '', fromRel = 0) => {
    const s = get();
    if (!s.edit) return -1;
    const n = s.edit.texts.length;
    const layer: TextLayer = {
      text,
      style: 'Outline',
      move: 'Pop',
      font: 'DM Sans',
      weight: 800,
      align: 'center',
      color: '#ffffff',
      size: 84,
      maxW: 0.84,
      x: 0.5,
      y: clamp(0.18 + n * 0.12, 0.08, 0.9),
      from: Math.max(0, Math.round(fromRel * 100) / 100),
      to: null,
    };
    set({
      history: appendHistory(s.history, cloneEdit(s.edit)),
      redoStack: [],
      edit: { ...s.edit, texts: [...s.edit.texts, layer] },
      selectedTextIdx: n,
    });
    return n;
  },

  updateText: (idx, patch, recordHistory = false) =>
    set((s) => {
      if (!s.edit || !s.edit.texts[idx]) return {};
      const texts = s.edit.texts.map((item, i) => (i === idx ? { ...item, ...patch } : item));
      const history = recordHistory ? appendHistory(s.history, cloneEdit(s.edit)) : s.history;
      const redoStack = recordHistory ? [] : s.redoStack;
      return { edit: { ...s.edit, texts }, history, redoStack };
    }),

  commitTextDrag: (idx, patch, beforeSnapshot) =>
    set((s) => {
      if (!s.edit || !s.edit.texts[idx]) return {};
      const texts = s.edit.texts.map((item, i) => (i === idx ? { ...item, ...patch } : item));
      const history = beforeSnapshot ? appendHistory(s.history, beforeSnapshot) : s.history;
      const redoStack = beforeSnapshot ? [] : s.redoStack;
      return { edit: { ...s.edit, texts }, history, redoStack };
    }),

  duplicateText: (idx) =>
    set((s) => {
      if (!s.edit || !s.edit.texts[idx]) return {};
      const copy = JSON.parse(JSON.stringify(s.edit.texts[idx])) as TextLayer;
      copy.y = clamp((copy.y ?? 0.5) + 0.06, 0.05, 0.95);
      const texts = [...s.edit.texts];
      texts.splice(idx + 1, 0, copy);
      return {
        history: appendHistory(s.history, cloneEdit(s.edit)),
        redoStack: [],
        edit: { ...s.edit, texts },
        selectedTextIdx: idx + 1,
      };
    }),

  splitTextAt: (idx, relTime, maxRel) => {
    const s = get();
    if (!s.edit || !s.edit.texts[idx]) return false;
    const orig = s.edit.texts[idx];
    const parts = splitTextLayerTiming(orig.from, orig.to, relTime, maxRel);
    if (!parts) return false;
    const left: TextLayer = { ...orig, from: parts.left.from, to: parts.left.to };
    const right: TextLayer = {
      ...(JSON.parse(JSON.stringify(orig)) as TextLayer),
      from: parts.right.from,
      to: parts.right.to,
    };
    const texts = [...s.edit.texts];
    texts.splice(idx, 1, left, right);
    set({
      history: appendHistory(s.history, cloneEdit(s.edit)),
      redoStack: [],
      edit: { ...s.edit, texts },
      selectedTextIdx: idx + 1,
      editingTextIdx: -1,
    });
    return true;
  },

  splitClipAt: (time) => {
    const s = get();
    if (!s.edit) return false;
    const cur = activeSegments(s.edit);
    const next = splitSegmentsAt(cur, time, 0.25);
    if (!next) return false;
    set({
      history: appendHistory(s.history, cloneEdit(s.edit)),
      redoStack: [],
      edit: {
        ...s.edit,
        segments: next,
        start: next[0].start,
        end: next[next.length - 1].end,
      },
    });
    return true;
  },

  deleteClipSegment: (idx) => {
    const s = get();
    if (!s.edit) return false;
    const cur = activeSegments(s.edit);
    const next = deleteSegmentAt(cur, idx);
    if (!next) return false;
    set({
      history: appendHistory(s.history, cloneEdit(s.edit)),
      redoStack: [],
      edit: {
        ...s.edit,
        segments: next,
        start: next[0].start,
        end: next[next.length - 1].end,
      },
    });
    return true;
  },

  mergeClipSegment: (idx) => {
    const s = get();
    if (!s.edit) return false;
    const cur = activeSegments(s.edit);
    const next = mergeSegmentsAt(cur, idx);
    if (!next) return false;
    const single = next.length === 1;
    set({
      history: appendHistory(s.history, cloneEdit(s.edit)),
      redoStack: [],
      edit: {
        ...s.edit,
        segments: single ? undefined : next,
        start: next[0].start,
        end: next[next.length - 1].end,
      },
    });
    return true;
  },

  resetClipCuts: () => {
    const s = get();
    if (!s.edit || !s.media) return;
    set({
      history: appendHistory(s.history, cloneEdit(s.edit)),
      redoStack: [],
      edit: {
        ...s.edit,
        segments: undefined,
        start: 0,
        end: s.media.duration,
      },
    });
  },

  deleteText: (idx) =>
    set((s) => {
      if (!s.edit || !s.edit.texts[idx]) return {};
      const texts = s.edit.texts.filter((_, i) => i !== idx);
      let sel = s.selectedTextIdx;
      if (sel === idx) sel = -1;
      else if (sel > idx) sel--;
      return {
        history: appendHistory(s.history, cloneEdit(s.edit)),
        redoStack: [],
        edit: { ...s.edit, texts },
        selectedTextIdx: sel,
        editingTextIdx: s.editingTextIdx === idx ? -1 : s.editingTextIdx,
      };
    }),

  moveText: (idx, dir) =>
    set((s) => {
      if (!s.edit) return {};
      const to = idx + dir;
      if (to < 0 || to >= s.edit.texts.length) return {};
      const texts = [...s.edit.texts];
      const [it] = texts.splice(idx, 1);
      texts.splice(to, 0, it);
      let sel = s.selectedTextIdx;
      if (sel === idx) sel = to;
      else if (sel === to) sel = idx;
      return {
        history: appendHistory(s.history, cloneEdit(s.edit)),
        redoStack: [],
        edit: { ...s.edit, texts },
        selectedTextIdx: sel,
      };
    }),

  reorderText: (fromIdx, toIdx) =>
    set((s) => {
      if (!s.edit) return {};
      if (
        fromIdx === toIdx ||
        fromIdx < 0 ||
        toIdx < 0 ||
        fromIdx >= s.edit.texts.length ||
        toIdx >= s.edit.texts.length
      ) {
        return {};
      }
      const texts = [...s.edit.texts];
      const [it] = texts.splice(fromIdx, 1);
      texts.splice(toIdx, 0, it);
      let sel = s.selectedTextIdx;
      if (sel === fromIdx) sel = toIdx;
      else if (fromIdx < toIdx && sel > fromIdx && sel <= toIdx) sel--;
      else if (fromIdx > toIdx && sel >= toIdx && sel < fromIdx) sel++;
      return {
        history: appendHistory(s.history, cloneEdit(s.edit)),
        redoStack: [],
        edit: { ...s.edit, texts },
        selectedTextIdx: sel,
      };
    }),

  copyTextStyle: (idx) =>
    set((s) => {
      const item = s.edit?.texts[idx];
      if (!item) return {};
      const { text: _t, x: _x, y: _y, from: _f, to: _to, ...style } = item;
      return { copiedStyle: JSON.parse(JSON.stringify(style)) as Partial<TextLayer> };
    }),

  pasteTextStyle: (idx) =>
    set((s) => {
      if (!s.edit || !s.edit.texts[idx] || !s.copiedStyle) return {};
      const copied = JSON.parse(JSON.stringify(s.copiedStyle)) as Partial<TextLayer>;
      const texts = s.edit.texts.map((item, i) => (i === idx ? { ...item, ...copied } : item));
      return {
        history: appendHistory(s.history, cloneEdit(s.edit)),
        redoStack: [],
        edit: { ...s.edit, texts },
      };
    }),
}));
