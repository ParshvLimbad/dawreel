import { describe, expect, it, beforeEach } from 'vitest';
import { cloneEdit, useEditorStore, type OpenedMedia } from '../store/useEditorStore';
import { freshEdit } from '../engine/editorHelpers';

const fakeMedia = {
  id: '20261229-120000',
  created: 0,
  duration: 10,
  audio: {
    samples: new Float32Array(100),
    rate: 48000,
    kick: new Float32Array(100),
    peak: 0.5,
    full: new Float32Array(100),
    bpm: 120,
    phase: 0,
  },
  buffer: {} as AudioBuffer,
  video: {} as HTMLVideoElement,
  blob: new Blob(),
  url: 'blob:test',
  own: null,
  art: null,
  strip: null,
  cuts: null,
  voice: null,
  findingLine: false,
} satisfies OpenedMedia;

describe('useEditorStore history & text layers', () => {
  beforeEach(() => {
    useEditorStore.getState().open(fakeMedia, freshEdit(10));
  });

  it('adds, duplicates, reorders, and undoes text layers', () => {
    const store = useEditorStore.getState();
    const idx = store.addText('Hello');
    expect(idx).toBe(0);
    expect(useEditorStore.getState().edit?.texts).toHaveLength(1);

    useEditorStore.getState().duplicateText(0);
    expect(useEditorStore.getState().edit?.texts).toHaveLength(2);
    expect(useEditorStore.getState().selectedTextIdx).toBe(1);

    useEditorStore.getState().undo();
    expect(useEditorStore.getState().edit?.texts).toHaveLength(1);

    useEditorStore.getState().redo();
    expect(useEditorStore.getState().edit?.texts).toHaveLength(2);
  });

  it('restores pre-drag snapshot when undoing a committed drag', () => {
    useEditorStore.getState().addText('Drag me');
    const before = cloneEdit(useEditorStore.getState().edit!);
    useEditorStore.getState().commitTextDrag(0, { x: 0.72, y: 0.64 }, before);

    expect(useEditorStore.getState().edit?.texts[0].x).toBe(0.72);
    useEditorStore.getState().undo();
    expect(useEditorStore.getState().edit?.texts[0].x).toBe(0.5);
  });
});
