import { ColorField } from '../ui/ColorField';
import { playback } from '../../engine/playback';
import { useEditorStore } from '../../store/useEditorStore';
import { Tooltip } from '../ui/Tooltip';

export function ExtrasSection() {
  const edit = useEditorStore((s) => s.edit);
  const busy = useEditorStore((s) => s.busy);

  if (!edit) return null;

  const update = (patch: Partial<typeof edit>) => {
    useEditorStore.getState().patchEdit(patch);
    playback.scheduleSave();
  };

  return (
    <>
      <h2>Extras</h2>
      <div className="row wrap start">
        <Tooltip label="Show playback progress bar">
          <label className="check">
            <input
              type="checkbox"
              disabled={busy}
              checked={edit.bar}
              onChange={(e) => update({ bar: e.target.checked })}
            />
            Progress bar
          </label>
        </Tooltip>
        <Tooltip label="Show reactive waveform overlay">
          <label className="check">
            <input
              type="checkbox"
              disabled={busy}
              checked={edit.wave}
              onChange={(e) => update({ wave: e.target.checked })}
            />
            Live waveform
          </label>
        </Tooltip>
        <Tooltip label="Accent color for overlays">
          <label className="check">
            Color
            <ColorField
              label="Accent color"
              disabled={busy}
              value={edit.accent}
              onChange={(hex) => update({ accent: hex })}
            />
          </label>
        </Tooltip>
      </div>
    </>
  );
}
