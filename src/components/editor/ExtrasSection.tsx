import { Check } from 'lucide-react';
import { DEFAULT_WAVE_OPTS, WAVE_PALETTES } from '../../engine/draw';
import { ColorField } from '../ui/ColorField';
import { playback } from '../../engine/playback';
import { useEditorStore } from '../../store/useEditorStore';
import type { WaveOptions, WavePosition, WaveStyle } from '../../types/project';
import { ChipGroup } from '../ui/ChipGroup';
import { Tooltip } from '../ui/Tooltip';

const SPEC_TOGGLES: ReadonlyArray<readonly [keyof WaveOptions, string, string]> = [
  ['lows', 'Lows', 'Show bass/kick band'],
  ['mids', 'Mids', 'Show midrange band'],
  ['highs', 'Highs', 'Show treble/air band'],
  ['grid', 'Grid', 'Show horizontal dB scanlines and center line'],
  ['glow', 'Glow', 'Show translucent bloom around peaks'],
  ['meter', 'Meter', 'Show right-edge level bar and dB readout'],
  ['backdrop', 'Backdrop', 'Show dark translucent bar behind the waveform'],
];

export function ExtrasSection() {
  const edit = useEditorStore((s) => s.edit);
  const busy = useEditorStore((s) => s.busy);

  if (!edit) return null;

  const update = (patch: Partial<typeof edit>) => {
    useEditorStore.getState().patchEdit(patch);
    playback.scheduleSave();
  };

  const waveOpts: WaveOptions = {
    ...DEFAULT_WAVE_OPTS,
    ...edit.waveOpts,
    style: edit.waveOpts?.style === 'bars' ? 'bars' : 'spectrum',
  };
  const patchWave = (patch: Partial<WaveOptions>) => {
    update({ waveOpts: { ...waveOpts, ...patch } });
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
        <Tooltip label="Show full-width reactive waveform overlay">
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

      {edit.wave && (
        <div style={{ marginTop: 'var(--s3)', display: 'flex', flexDirection: 'column', gap: 'var(--s2)' }}>
          <div className="row wrap start" style={{ gap: 'var(--s2)' }}>
            <ChipGroup<WaveStyle>
              items={[
                { value: 'spectrum', label: 'Spectrum' },
                { value: 'bars', label: 'Bars' },
              ]}
              value={waveOpts.style}
              disabled={busy}
              onChange={(style) => patchWave({ style })}
            />
            <ChipGroup<WavePosition>
              items={[
                { value: 'bottom', label: 'Bottom' },
                { value: 'top', label: 'Top' },
              ]}
              value={waveOpts.pos}
              disabled={busy}
              onChange={(pos) => patchWave({ pos })}
            />
          </div>

          <div className="grid">
            <label className="slide">
              Height
              <input
                type="range"
                min={0.06}
                max={0.28}
                step={0.01}
                disabled={busy}
                value={waveOpts.height}
                onChange={(e) => patchWave({ height: Number(e.target.value) })}
              />
            </label>
            <label className="slide">
              Gain
              <input
                type="range"
                min={0.4}
                max={2.2}
                step={0.05}
                disabled={busy}
                value={waveOpts.gain}
                onChange={(e) => patchWave({ gain: Number(e.target.value) })}
              />
            </label>
            <label className="slide">
              Opacity
              <input
                type="range"
                min={0.2}
                max={1}
                step={0.02}
                disabled={busy}
                value={waveOpts.opacity}
                onChange={(e) => patchWave({ opacity: Number(e.target.value) })}
              />
            </label>
            {waveOpts.style === 'spectrum' && (
              <label className="slide">
                Window
                <input
                  type="range"
                  min={1.2}
                  max={6}
                  step={0.1}
                  disabled={busy}
                  value={waveOpts.window}
                  onChange={(e) => patchWave({ window: Number(e.target.value) })}
                />
              </label>
            )}
          </div>

          {waveOpts.style === 'spectrum' && (
            <>
              <div className="chips" role="group" aria-label="Waveform color palettes">
                {WAVE_PALETTES.map((p) => {
                  const active =
                    waveOpts.lowColor.toLowerCase() === p.lowColor.toLowerCase() &&
                    waveOpts.midColor.toLowerCase() === p.midColor.toLowerCase() &&
                    waveOpts.highColor.toLowerCase() === p.highColor.toLowerCase();
                  return (
                    <button
                      key={p.name}
                      type="button"
                      className={active ? 'on' : undefined}
                      aria-pressed={active}
                      disabled={busy}
                      onClick={() =>
                        patchWave({
                          lowColor: p.lowColor,
                          midColor: p.midColor,
                          highColor: p.highColor,
                        })
                      }
                    >
                      <span
                        aria-hidden="true"
                        style={{
                          width: 14,
                          height: 8,
                          borderRadius: 999,
                          display: 'inline-block',
                          background: `linear-gradient(90deg, ${p.lowColor}, ${p.midColor}, ${p.highColor})`,
                        }}
                      />
                      {p.name}
                    </button>
                  );
                })}
              </div>

              <div className="row wrap start" style={{ gap: 'var(--s3)' }}>
                <label className="check">
                  Lows
                  <input
                    type="color"
                    aria-label="Lows color"
                    disabled={busy}
                    value={waveOpts.lowColor}
                    onChange={(e) => patchWave({ lowColor: e.target.value })}
                  />
                </label>
                <label className="check">
                  Mids
                  <input
                    type="color"
                    aria-label="Mids color"
                    disabled={busy}
                    value={waveOpts.midColor}
                    onChange={(e) => patchWave({ midColor: e.target.value })}
                  />
                </label>
                <label className="check">
                  Highs
                  <input
                    type="color"
                    aria-label="Highs color"
                    disabled={busy}
                    value={waveOpts.highColor}
                    onChange={(e) => patchWave({ highColor: e.target.value })}
                  />
                </label>
                <label className="check">
                  BG
                  <input
                    type="color"
                    aria-label="Waveform background color"
                    disabled={busy}
                    value={waveOpts.meterBg}
                    onChange={(e) => patchWave({ meterBg: e.target.value })}
                  />
                </label>
              </div>
            </>
          )}

          <div className="chips" role="group" aria-label="Waveform layers">
            {SPEC_TOGGLES.filter(([key]) => waveOpts.style === 'spectrum' || key === 'glow').map(
              ([key, label, tip]) => {
                const on = Boolean(waveOpts[key]);
                return (
                  <Tooltip key={key} label={tip}>
                    <button
                      type="button"
                      className={on ? 'on' : undefined}
                      aria-pressed={on}
                      disabled={busy}
                      onClick={() => patchWave({ [key]: !on })}
                    >
                      {on && <Check size={12} strokeWidth={2.75} aria-hidden="true" />}
                      {label}
                    </button>
                  </Tooltip>
                );
              },
            )}
          </div>
        </div>
      )}
    </>
  );
}
