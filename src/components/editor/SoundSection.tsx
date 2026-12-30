import { playback } from '../../engine/playback';
import { useEditorStore } from '../../store/useEditorStore';
import { ChipGroup } from '../ui/ChipGroup';
import { Tooltip } from '../ui/Tooltip';

const SPEEDS = [
  { value: 1, label: 'Original speed' },
  { value: 0.8, label: 'Slowed' },
  { value: 0.9, label: 'Slightly slowed' },
  { value: 1.15, label: 'Sped up' },
] as const;

export function SoundSection() {
  const edit = useEditorStore((s) => s.edit);
  const hasVoice = useEditorStore((s) => Boolean(s.media?.voice));
  const busy = useEditorStore((s) => s.busy);

  if (!edit) return null;

  const update = (patch: Partial<typeof edit>, sound = true) => {
    useEditorStore.getState().patchEdit(patch);
    if (sound) playback.applySound();
    playback.scheduleSave();
  };

  return (
    <>
      <h2>Sound</h2>
      <ChipGroup
        items={SPEEDS}
        value={edit.speed}
        disabled={busy}
        onChange={(speed) => update({ speed })}
      />
      <div className="grid">
        <Tooltip label="Reverb wet amount">
          <label className="slide">
            Reverb
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              disabled={busy}
              value={edit.reverb}
              onChange={(e) => update({ reverb: Number(e.target.value) })}
            />
          </label>
        </Tooltip>
        <Tooltip label="Output audio level">
          <label className="slide">
            Volume
            <input
              type="range"
              min={0}
              max={1.5}
              step={0.01}
              disabled={busy}
              value={edit.volume}
              onChange={(e) => update({ volume: Number(e.target.value) })}
            />
          </label>
        </Tooltip>
        <Tooltip label="Fade-in length in seconds">
          <label className="slide">
            Fade in
            <input
              type="range"
              min={0}
              max={5}
              step={0.1}
              disabled={busy}
              value={edit.fadeIn}
              onChange={(e) => update({ fadeIn: Number(e.target.value) }, false)}
            />
          </label>
        </Tooltip>
        <Tooltip label="Fade-out length in seconds">
          <label className="slide">
            Fade out
            <input
              type="range"
              min={0}
              max={5}
              step={0.1}
              disabled={busy}
              value={edit.fadeOut}
              onChange={(e) => update({ fadeOut: Number(e.target.value) }, false)}
            />
          </label>
        </Tooltip>
      </div>
      {hasVoice && (
        <Tooltip label="Microphone track level">
          <label className="slide">
            Your voice
            <input
              type="range"
              min={0}
              max={3}
              step={0.01}
              disabled={busy}
              value={edit.voice}
              onChange={(e) => update({ voice: Number(e.target.value) })}
            />
          </label>
        </Tooltip>
      )}
      <Tooltip label="Raise quiet recordings toward full peak level">
        <label className="check gap">
          <input
            type="checkbox"
            disabled={busy}
            checked={edit.normalize}
            onChange={(e) => update({ normalize: e.target.checked })}
          />
          Bring quiet recordings up to full level
        </label>
      </Tooltip>
    </>
  );
}
