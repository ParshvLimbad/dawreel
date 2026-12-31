import { Check, RotateCcw } from 'lucide-react';
import { activeBeatMoves, DEFAULT_ADJUST, LOOKS } from '../../engine/draw';
import { playback } from '../../engine/playback';
import { useEditorStore } from '../../store/useEditorStore';
import type { BeatMoveKey, ImageAdjust } from '../../types/project';
import { ChipGroup } from '../ui/ChipGroup';
import { Tooltip } from '../ui/Tooltip';

const MOVES: readonly BeatMoveKey[] = ['None', 'Zoom', 'Pulse', 'Shake', 'Flash'];

export function LookSection() {
  const edit = useEditorStore((s) => s.edit);
  const busy = useEditorStore((s) => s.busy);

  if (!edit) return null;

  const update = (patch: Partial<typeof edit>) => {
    useEditorStore.getState().patchEdit(patch);
    playback.scheduleSave();
  };

  const adjust: ImageAdjust = { ...DEFAULT_ADJUST, ...edit.adjust };
  const isAdjusted =
    Math.abs(adjust.brightness - 1) > 0.005 ||
    Math.abs(adjust.contrast - 1) > 0.005 ||
    Math.abs(adjust.saturation - 1) > 0.005 ||
    Math.abs(adjust.warmth) > 0.005 ||
    adjust.fade > 0.005 ||
    adjust.vignette > 0.005;

  const patchAdjust = <K extends keyof ImageAdjust>(key: K, value: ImageAdjust[K]) => {
    update({ adjust: { ...adjust, [key]: value } });
  };

  const selectedMoves = activeBeatMoves(edit);

  const toggleMove = (m: BeatMoveKey) => {
    if (m === 'None') {
      update({ move: 'None', moves: [] });
      return;
    }
    const next = selectedMoves.includes(m)
      ? selectedMoves.filter((x) => x !== m)
      : [...selectedMoves, m];
    update({ move: next[0] ?? 'None', moves: next });
  };

  return (
    <>
      <h2>Look</h2>
      <ChipGroup
        items={LOOKS.map((l) => ({ value: l, label: l }))}
        value={edit.look}
        disabled={busy}
        onChange={(look) => update({ look })}
      />
      <Tooltip label="Glow intensity for look effects">
        <label className="slide">
          Glow
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            disabled={busy}
            value={edit.glow}
            onChange={(e) => update({ glow: Number(e.target.value) })}
          />
        </label>
      </Tooltip>

      <div className="row" style={{ marginTop: 'var(--s3)' }}>
        <h3 style={{ margin: 0 }}>Adjust</h3>
        <button
          type="button"
          className="sm"
          disabled={busy || !isAdjusted}
          onClick={() => update({ adjust: { ...DEFAULT_ADJUST } })}
        >
          <RotateCcw size={11} strokeWidth={2.25} aria-hidden="true" />
          Reset
        </button>
      </div>
      <div className="grid">
        <label className="slide">
          Bright
          <input
            type="range"
            min={0.5}
            max={1.5}
            step={0.01}
            aria-label="Brightness"
            disabled={busy}
            value={adjust.brightness}
            onChange={(e) => patchAdjust('brightness', Number(e.target.value))}
          />
        </label>
        <label className="slide">
          Contrast
          <input
            type="range"
            min={0.5}
            max={1.5}
            step={0.01}
            aria-label="Contrast"
            disabled={busy}
            value={adjust.contrast}
            onChange={(e) => patchAdjust('contrast', Number(e.target.value))}
          />
        </label>
        <label className="slide">
          Color
          <input
            type="range"
            min={0}
            max={2}
            step={0.01}
            aria-label="Saturation"
            disabled={busy}
            value={adjust.saturation}
            onChange={(e) => patchAdjust('saturation', Number(e.target.value))}
          />
        </label>
        <label className="slide">
          Warmth
          <input
            type="range"
            min={-1}
            max={1}
            step={0.02}
            aria-label="Warmth"
            disabled={busy}
            value={adjust.warmth}
            onChange={(e) => patchAdjust('warmth', Number(e.target.value))}
          />
        </label>
        <label className="slide">
          Fade
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            aria-label="Fade"
            disabled={busy}
            value={adjust.fade}
            onChange={(e) => patchAdjust('fade', Number(e.target.value))}
          />
        </label>
        <label className="slide">
          Vignette
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            aria-label="Vignette"
            disabled={busy}
            value={adjust.vignette}
            onChange={(e) => patchAdjust('vignette', Number(e.target.value))}
          />
        </label>
      </div>

      <h3>Move with the beat</h3>
      <div className="chips" role="group" aria-label="Move with the beat">
        {MOVES.map((m) => {
          const on = m === 'None' ? selectedMoves.length === 0 : selectedMoves.includes(m);
          return (
            <button
              key={m}
              type="button"
              className={on ? 'on' : undefined}
              aria-pressed={on}
              disabled={busy}
              onClick={() => toggleMove(m)}
            >
              {on && <Check size={12} strokeWidth={2.75} aria-hidden="true" />}
              {m}
            </button>
          );
        })}
      </div>
      <div className="grid">
        <Tooltip label="Beat motion intensity">
          <label className="slide">
            Strength
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              disabled={busy}
              value={edit.motion}
              onChange={(e) => update({ motion: Number(e.target.value) })}
            />
          </label>
        </Tooltip>
        <Tooltip label="Ignore weaker hits so only core kicks trigger motion">
          <label className="slide">
            Threshold
            <input
              type="range"
              min={0}
              max={0.85}
              step={0.01}
              disabled={busy}
              value={edit.beatThreshold ?? 0.3}
              onChange={(e) => update({ beatThreshold: Number(e.target.value) })}
            />
          </label>
        </Tooltip>
        <Tooltip label="Lock motion to BPM grid (0% = pure lowpass audio, 100% = strict BPM)">
          <label className="slide">
            BPM lock
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              disabled={busy}
              value={edit.beatLock ?? 0.65}
              onChange={(e) => update({ beatLock: Number(e.target.value) })}
            />
          </label>
        </Tooltip>
        <Tooltip label="Smooth attack & decay of beat motion (0% = snappy hit, 100% = silky glide)">
          <label className="slide">
            Smooth
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              disabled={busy}
              value={edit.beatSmooth ?? 0.35}
              onChange={(e) => update({ beatSmooth: Number(e.target.value) })}
            />
          </label>
        </Tooltip>
      </div>
    </>
  );
}
