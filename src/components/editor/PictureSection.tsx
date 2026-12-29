import { Image, RefreshCw, Trash2 } from 'lucide-react';
import { useRef } from 'react';
import { FORMATS } from '../../engine/draw';
import { playback } from '../../engine/playback';
import { NOTES, shiftKey } from '../../engine/sound';
import { VIZ } from '../../engine/visuals';
import { useEditorStore } from '../../store/useEditorStore';
import { useUiStore } from '../../store/useUiStore';
import type { BgMode, FitMode, FormatKey } from '../../types/project';
import { ChipGroup } from '../ui/ChipGroup';
import { Tooltip } from '../ui/Tooltip';

const BG_ITEMS: ReadonlyArray<{ value: BgMode; label: string }> = [
  { value: 'screen', label: 'My DAW' },
  { value: 'visual', label: 'Visualizer' },
  { value: 'own', label: 'My own video' },
];

const FIT_ITEMS: ReadonlyArray<{ value: FitMode; label: string }> = [
  { value: 'fill', label: 'Fill the shape' },
  { value: 'whole', label: 'Show everything, blur the rest' },
];

export function PictureSection() {
  const artFileRef = useRef<HTMLInputElement>(null);
  const ownFileRef = useRef<HTMLInputElement>(null);

  const edit = useEditorStore((s) => s.edit);
  const hasStrip = useEditorStore((s) => Boolean(s.media?.strip));
  const busy = useEditorStore((s) => s.busy);

  if (!edit) return null;

  const update = (patch: Partial<typeof edit>) => {
    useEditorStore.getState().patchEdit(patch);
    playback.scheduleSave();
  };

  return (
    <>
      <h2>Picture</h2>
      <ChipGroup
        items={BG_ITEMS}
        value={edit.bg}
        disabled={busy}
        onChange={(v) => {
          if (v === 'own') {
            ownFileRef.current?.click();
            return;
          }
          update({ bg: v });
        }}
      />

      {edit.bg === 'visual' && (
        <div className="gap">
          <ChipGroup
            items={VIZ.map((v) => ({ value: v, label: v }))}
            value={edit.viz}
            disabled={busy}
            onChange={(viz) => update({ viz })}
          />
          <div className="row gap">
            <Tooltip label="Song title shown on visualizer">
              <input
                type="text"
                className="grow"
                maxLength={60}
                placeholder="Song title"
                aria-label="Song title"
                disabled={busy}
                value={edit.title}
                onChange={(e) => update({ title: e.target.value })}
              />
            </Tooltip>
            <Tooltip label="Artist name remembered for each reel">
              <input
                type="text"
                className="grow"
                maxLength={40}
                placeholder="Artist"
                aria-label="Artist"
                disabled={busy}
                value={edit.artist}
                onChange={(e) => {
                  useUiStore.getState().setPref('artist', e.target.value);
                  update({ artist: e.target.value });
                }}
              />
            </Tooltip>
          </div>
          <div className="row gap">
            <Tooltip label="Estimated key; verify by ear">
              <label className="check">
                Key
                <input
                  type="text"
                  list="dawreel-keys"
                  maxLength={20}
                  placeholder="F minor"
                  aria-label="Musical key"
                  style={{ width: 112 }}
                  disabled={busy}
                  value={edit.key ?? ''}
                  onChange={(e) => update({ key: e.target.value })}
                />
              </label>
            </Tooltip>
            <datalist id="dawreel-keys">
              {NOTES.flatMap((n) => [
                <option key={`${n}m`} value={`${n} minor`} />,
                <option key={`${n}M`} value={`${n} major`} />,
              ])}
            </datalist>
            <Tooltip label={edit.art ? 'Remove cover art image' : 'Choose cover art image'}>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  if (edit.art) playback.removeCoverArt();
                  else artFileRef.current?.click();
                }}
              >
                {edit.art ? (
                  <>
                    <Trash2 size={15} strokeWidth={2} aria-hidden="true" />
                    Remove cover art
                  </>
                ) : (
                  <>
                    <Image size={15} strokeWidth={2} aria-hidden="true" />
                    Cover art
                  </>
                )}
              </button>
            </Tooltip>
          </div>
          {edit.speed !== 1 && edit.key && (
            <p className="hint" style={{ marginBottom: 0 }}>
              Shown as {Math.round(edit.bpm * edit.speed)} BPM, {shiftKey(edit.key, edit.speed)} at this speed.
            </p>
          )}
        </div>
      )}

      <input
        ref={artFileRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void playback.pickCoverArt(f);
        }}
      />

      {hasStrip && edit.bg === 'screen' && (
        <div className="gap">
          <div className="row">
            <Tooltip label="Lock the playhead horizontally while notes scroll. Turn off if your DAW already uses continuous scrolling.">
              <label className="check">
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={edit.follow}
                  onChange={(e) => {
                    update({ follow: e.target.checked });
                    if (e.target.checked && !edit.line) void playback.findLine();
                  }}
                />
                Keep playhead in place
              </label>
            </Tooltip>
            {edit.follow && (
              <Tooltip label="Re-run playhead tracking on this recording">
                <button
                  type="button"
                  className="sm"
                  disabled={busy}
                  onClick={() => void playback.findLine()}
                >
                  <RefreshCw size={12} strokeWidth={2.25} aria-hidden="true" />
                  Re-track
                </button>
              </Tooltip>
            )}
          </div>
          <Tooltip label="Horizontal anchor for the playhead">
            <label className="slide">
              Line position
              <input
                type="range"
                min={0.1}
                max={0.9}
                step={0.01}
                disabled={busy}
                value={edit.linePos}
                onChange={(e) => update({ linePos: Number(e.target.value) })}
              />
            </label>
          </Tooltip>
        </div>
      )}

      <h3>Shape</h3>
      <ChipGroup
        items={(Object.keys(FORMATS) as FormatKey[]).map((f) => ({ value: f, label: f }))}
        value={edit.format}
        disabled={busy}
        onChange={(format) => {
          update({ format });
          playback.syncCanvasSize();
        }}
      />
      <ChipGroup
        className="gap"
        items={FIT_ITEMS}
        value={edit.fit}
        disabled={busy}
        onChange={(fit) => update({ fit })}
      />
      <input
        ref={ownFileRef}
        type="file"
        accept="video/mp4,video/webm,video/quicktime,.mkv"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void playback.pickOwnVideo(f);
        }}
      />
    </>
  );
}
