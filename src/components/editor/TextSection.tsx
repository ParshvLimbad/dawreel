import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowDown,
  ArrowUp,
  Copy,
  Plus,
  Trash2,
} from 'lucide-react';
import { MOVES, STYLES, WEIGHTS } from '../../engine/draw';
import { playback } from '../../engine/playback';
import { useEditorStore } from '../../store/useEditorStore';
import type { TextAlignKey, TextMoveKey, TextStyleKey } from '../../types/project';
import { Select } from '../ui/Select';
import { Tooltip } from '../ui/Tooltip';
import { FontPicker } from './FontPicker';
import { TextPresetsPopover } from './TextPresetsPopover';
import styles from './TextSection.module.css';

const IDEAS = [
  'sound on for this one',
  'wait for the drop',
  'wear headphones for this',
  'turn up the bass',
  'day 12 of making beats',
  'made from one sample',
  'who should rap on this?',
  'would you slide on this?',
  'rate it 1 to 10',
  'guess the BPM',
  'drop a bar on this',
  'cooking at 3 am',
  'from loop to full beat',
  'before vs after mixing',
  'making a beat in 10 min',
  'late night studio vibes',
  'unreleased heat',
  'finish the beat?',
];

export function TextSection() {
  const edit = useEditorStore((s) => s.edit);
  const selectedTextIdx = useEditorStore((s) => s.selectedTextIdx);
  const copiedStyle = useEditorStore((s) => s.copiedStyle);
  const busy = useEditorStore((s) => s.busy);

  if (!edit) return null;

  const handleAdd = (text = '') => {
    const idx = useEditorStore.getState().addText(text);
    playback.scheduleSave();
    if (!text && idx >= 0) {
      useEditorStore.getState().setEditingText(idx);
    }
  };

  return (
    <>
      <h2>Text</h2>
      {edit.texts.map((item, i) => {
        const sel = i === selectedTextIdx;
        const label = (item.text || '').replace(/\s+/g, ' ').trim() || 'Empty text';
        const span = `${(item.from ?? 0).toFixed(1)}s–${item.to == null ? 'end' : `${item.to.toFixed(1)}s`}`;
        const alignCur: TextAlignKey = item.align || 'center';
        const styleVal: TextStyleKey = item.style || 'Outline';
        const isBox = styleVal.endsWith('box');
        const isOutline = styleVal === 'Outline';

        const head = (
          <div
            className={styles.head}
            onClick={() => {
              const st = useEditorStore.getState();
              const next = sel ? -1 : i;
              st.setSelectedText(next);
              if (next >= 0 && st.media && st.edit) {
                const rel = (st.media.video.currentTime - st.edit.start) / st.edit.speed;
                if (rel < (item.from ?? 0) || (item.to != null && rel >= item.to)) {
                  playback.seek(st.edit.start + (item.from ?? 0) * st.edit.speed + 0.05);
                }
              }
            }}
          >
            <span className={styles.sum}>{label}</span>
            <span className={`num ${styles.time}`}>{span}</span>
            <Tooltip label="Bring forward">
              <button
                type="button"
                className={styles.headBtn}
                aria-label="Move layer up"
                disabled={busy || i === edit.texts.length - 1}
                onClick={(e) => {
                  e.stopPropagation();
                  useEditorStore.getState().moveText(i, 1);
                  playback.scheduleSave();
                }}
              >
                <ArrowUp size={12} strokeWidth={2.25} aria-hidden="true" />
              </button>
            </Tooltip>
            <Tooltip label="Send backward">
              <button
                type="button"
                className={styles.headBtn}
                aria-label="Move layer down"
                disabled={busy || i === 0}
                onClick={(e) => {
                  e.stopPropagation();
                  useEditorStore.getState().moveText(i, -1);
                  playback.scheduleSave();
                }}
              >
                <ArrowDown size={12} strokeWidth={2.25} aria-hidden="true" />
              </button>
            </Tooltip>
            <Tooltip label="Duplicate (Ctrl+D)">
              <button
                type="button"
                className={styles.headBtn}
                aria-label="Duplicate layer"
                disabled={busy}
                onClick={(e) => {
                  e.stopPropagation();
                  useEditorStore.getState().duplicateText(i);
                  playback.scheduleSave();
                }}
              >
                <Copy size={12} strokeWidth={2} aria-hidden="true" />
              </button>
            </Tooltip>
            <Tooltip label="Delete (Del)">
              <button
                type="button"
                className={styles.headBtn}
                aria-label="Remove layer"
                disabled={busy}
                onClick={(e) => {
                  e.stopPropagation();
                  useEditorStore.getState().deleteText(i);
                  playback.scheduleSave();
                }}
              >
                <Trash2 size={12} strokeWidth={2} aria-hidden="true" />
              </button>
            </Tooltip>
          </div>
        );

        if (!sel) {
          return (
            <div key={i} className={styles.card}>
              {head}
            </div>
          );
        }

        const update = (patch: Partial<typeof item>, record = false) => {
          useEditorStore.getState().updateText(i, patch, record);
          playback.scheduleSave();
        };

        const nowRel = () => {
          const st = useEditorStore.getState();
          if (!st.media || !st.edit) return 0;
          return Math.max(0, Math.round(((st.media.video.currentTime - st.edit.start) / st.edit.speed) * 10) / 10);
        };

        return (
          <div key={i} className={`${styles.card} ${styles.selected}`}>
            {head}
            <textarea
              className={styles.textarea}
              placeholder="Type your text (Enter for new line)"
              maxLength={240}
              aria-label="Text"
              disabled={busy}
              value={item.text ?? ''}
              onFocus={() => useEditorStore.getState().pushHistory()}
              onChange={(e) => update({ text: e.target.value })}
            />
            <div className={styles.cardRow}>
              <Select
                compact
                ariaLabel="Text style"
                disabled={busy}
                value={styleVal}
                onValueChange={(v) => update({ style: v as TextStyleKey }, true)}
                options={STYLES.map((s) => ({ value: s, label: s }))}
              />
              <Select
                compact
                ariaLabel="Text animation"
                disabled={busy}
                value={item.move || 'None'}
                onValueChange={(v) => update({ move: v as TextMoveKey }, true)}
                options={MOVES.map((m) => ({ value: m, label: m === 'None' ? 'No animation' : m }))}
              />
              <FontPicker
                value={item.font || 'DM Sans'}
                weight={item.weight ?? 800}
                disabled={busy}
                onChange={(font) => update({ font }, true)}
                onFontReady={() => playback.paint()}
              />
              <Select
                compact
                ariaLabel="Font weight"
                disabled={busy}
                value={String(item.weight ?? 800)}
                onValueChange={(v) => update({ weight: Number(v) }, true)}
                options={WEIGHTS.map(([w, lbl]) => ({ value: String(w), label: lbl }))}
              />
            </div>

            <div className={styles.cardRow}>
              <Tooltip label="Align text left">
                <button
                  type="button"
                  className={`${styles.alignBtn} ${alignCur === 'left' ? 'on' : ''}`}
                  aria-label="Align text left"
                  disabled={busy}
                  onClick={() => update({ align: 'left' }, true)}
                >
                  <AlignLeft size={14} strokeWidth={2.25} aria-hidden="true" />
                </button>
              </Tooltip>
              <Tooltip label="Align text center">
                <button
                  type="button"
                  className={`${styles.alignBtn} ${alignCur === 'center' ? 'on' : ''}`}
                  aria-label="Align text center"
                  disabled={busy}
                  onClick={() => update({ align: 'center' }, true)}
                >
                  <AlignCenter size={14} strokeWidth={2.25} aria-hidden="true" />
                </button>
              </Tooltip>
              <Tooltip label="Align text right">
                <button
                  type="button"
                  className={`${styles.alignBtn} ${alignCur === 'right' ? 'on' : ''}`}
                  aria-label="Align text right"
                  disabled={busy}
                  onClick={() => update({ align: 'right' }, true)}
                >
                  <AlignRight size={14} strokeWidth={2.25} aria-hidden="true" />
                </button>
              </Tooltip>
              <Tooltip label="Center horizontally on canvas">
                <button type="button" className="sm" disabled={busy} onClick={() => update({ x: 0.5 }, true)}>
                  Center X
                </button>
              </Tooltip>
              <Tooltip label="Center vertically on canvas">
                <button type="button" className="sm" disabled={busy} onClick={() => update({ y: 0.5 }, true)}>
                  Center Y
                </button>
              </Tooltip>
              <Tooltip label="Text color">
                <label>
                  Text
                  <input
                    type="color"
                    aria-label="Text color"
                    disabled={busy}
                    value={item.color || '#ffffff'}
                    onFocus={() => useEditorStore.getState().pushHistory()}
                    onChange={(e) => update({ color: e.target.value })}
                  />
                </label>
              </Tooltip>
              {isOutline && (
                <Tooltip label="Outline color">
                  <label>
                    Line
                    <input
                      type="color"
                      aria-label="Outline color"
                      disabled={busy}
                      value={item.strokeColor || '#000000'}
                      onFocus={() => useEditorStore.getState().pushHistory()}
                      onChange={(e) => update({ strokeColor: e.target.value })}
                    />
                  </label>
                </Tooltip>
              )}
              {isBox && (
                <Tooltip label="Box background color">
                  <label>
                    Box
                    <input
                      type="color"
                      aria-label="Box color"
                      disabled={busy}
                      value={item.boxColor || (styleVal === 'Dark box' ? '#0c0e0a' : '#ffffff')}
                      onFocus={() => useEditorStore.getState().pushHistory()}
                      onChange={(e) => update({ boxColor: e.target.value })}
                    />
                  </label>
                </Tooltip>
              )}
              <Tooltip label="Add drop shadow behind text">
                <label className="check">
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={Boolean(item.shadow)}
                    onChange={(e) => update({ shadow: e.target.checked }, true)}
                  />
                  Shadow
                </label>
              </Tooltip>
              {item.shadow && (
                <Tooltip label="Shadow color">
                  <input
                    type="color"
                    aria-label="Shadow color"
                    disabled={busy}
                    value={item.shadowColor || '#000000'}
                    onFocus={() => useEditorStore.getState().pushHistory()}
                    onChange={(e) => update({ shadowColor: e.target.value })}
                  />
                </Tooltip>
              )}
            </div>

            {item.shadow && (
              <div className={styles.gridSm}>
                <label className={styles.slideSm}>
                  Blur
                  <input
                    type="range"
                    min={0}
                    max={60}
                    step={1}
                    disabled={busy}
                    value={item.shadowBlur ?? 16}
                    onFocus={() => useEditorStore.getState().pushHistory()}
                    onChange={(e) => update({ shadowBlur: Number(e.target.value) })}
                  />
                </label>
                <label className={styles.slideSm}>
                  Offset Y
                  <input
                    type="range"
                    min={-30}
                    max={30}
                    step={1}
                    disabled={busy}
                    value={item.shadowY ?? 6}
                    onFocus={() => useEditorStore.getState().pushHistory()}
                    onChange={(e) => update({ shadowY: Number(e.target.value) })}
                  />
                </label>
                <label className={styles.slideSm}>
                  Offset X
                  <input
                    type="range"
                    min={-30}
                    max={30}
                    step={1}
                    disabled={busy}
                    value={item.shadowX ?? 0}
                    onFocus={() => useEditorStore.getState().pushHistory()}
                    onChange={(e) => update({ shadowX: Number(e.target.value) })}
                  />
                </label>
              </div>
            )}

            <div className={styles.gridSm}>
              <label className={styles.slideSm}>
                Size
                <input
                  type="range"
                  min={20}
                  max={240}
                  disabled={busy}
                  value={item.size ?? 84}
                  onFocus={() => useEditorStore.getState().pushHistory()}
                  onChange={(e) => update({ size: Number(e.target.value) })}
                />
              </label>
              <label className={styles.slideSm}>
                Width
                <input
                  type="range"
                  min={0.2}
                  max={0.96}
                  step={0.01}
                  disabled={busy}
                  value={item.maxW ?? 0.84}
                  onFocus={() => useEditorStore.getState().pushHistory()}
                  onChange={(e) => update({ maxW: Number(e.target.value) })}
                />
              </label>
              <label className={styles.slideSm}>
                Line gap
                <input
                  type="range"
                  min={0.9}
                  max={1.8}
                  step={0.02}
                  disabled={busy}
                  value={item.lineH ?? 1.22}
                  onFocus={() => useEditorStore.getState().pushHistory()}
                  onChange={(e) => update({ lineH: Number(e.target.value) })}
                />
              </label>
              <label className={styles.slideSm}>
                Rotate
                <input
                  type="range"
                  min={-45}
                  max={45}
                  step={1}
                  disabled={busy}
                  value={item.rotate ?? 0}
                  onFocus={() => useEditorStore.getState().pushHistory()}
                  onChange={(e) => update({ rotate: Number(e.target.value) })}
                />
              </label>
              <label className={styles.slideSm}>
                Opacity
                <input
                  type="range"
                  min={0.1}
                  max={1}
                  step={0.02}
                  disabled={busy}
                  value={item.opacity ?? 1}
                  onFocus={() => useEditorStore.getState().pushHistory()}
                  onChange={(e) => update({ opacity: Number(e.target.value) })}
                />
              </label>
              {isBox && (
                <label className={styles.slideSm}>
                  Radius
                  <input
                    type="range"
                    min={0}
                    max={48}
                    step={1}
                    disabled={busy}
                    value={item.boxRadius ?? 14}
                    onFocus={() => useEditorStore.getState().pushHistory()}
                    onChange={(e) => update({ boxRadius: Number(e.target.value) })}
                  />
                </label>
              )}
            </div>

            <div className={styles.cardRow}>
              <label>
                From
                <input
                  type="number"
                  className={styles.sec}
                  min={0}
                  step={0.1}
                  disabled={busy}
                  value={item.from ?? 0}
                  onFocus={() => useEditorStore.getState().pushHistory()}
                  onChange={(e) => update({ from: e.target.value === '' ? 0 : Math.max(0, Number(e.target.value)) })}
                />
                s
              </label>
              <Tooltip label="Set start time to current playhead">
                <button type="button" className="sm" disabled={busy} onClick={() => update({ from: nowRel() }, true)}>
                  Now
                </button>
              </Tooltip>
              <label>
                to
                <input
                  type="number"
                  className={styles.sec}
                  min={0}
                  step={0.1}
                  placeholder="end"
                  disabled={busy}
                  value={item.to ?? ''}
                  onFocus={() => useEditorStore.getState().pushHistory()}
                  onChange={(e) =>
                    update({ to: e.target.value === '' ? null : Math.max(0, Number(e.target.value)) })
                  }
                />
                s
              </label>
              <Tooltip label="Set end time to current playhead">
                <button
                  type="button"
                  className="sm"
                  disabled={busy}
                  onClick={() => update({ to: Math.max((item.from ?? 0) + 0.1, nowRel()) }, true)}
                >
                  Now
                </button>
              </Tooltip>
              <span className="grow" />
              <TextPresetsPopover
                currentItem={item}
                disabled={busy}
                onApply={(style) => update(style, true)}
                onFontReady={() => playback.paint()}
              />
              <Tooltip label="Copy text style">
                <button
                  type="button"
                  className="sm"
                  disabled={busy}
                  onClick={() => useEditorStore.getState().copyTextStyle(i)}
                >
                  Copy style
                </button>
              </Tooltip>
              <Tooltip label="Paste copied style onto this layer">
                <button
                  type="button"
                  className="sm"
                  disabled={busy || !copiedStyle}
                  onClick={() => {
                    useEditorStore.getState().pasteTextStyle(i);
                    playback.scheduleSave();
                  }}
                >
                  Paste
                </button>
              </Tooltip>
            </div>
          </div>
        );
      })}

      <Tooltip label="Add a text caption layer">
        <button type="button" className="wide" disabled={busy} onClick={() => handleAdd()}>
          <Plus size={16} strokeWidth={2.25} aria-hidden="true" />
          Add text
        </button>
      </Tooltip>

      <div className="chips">
        {IDEAS.map((idea) => (
          <button key={idea} type="button" disabled={busy} onClick={() => handleAdd(idea)}>
            {idea}
          </button>
        ))}
      </div>
    </>
  );
}
