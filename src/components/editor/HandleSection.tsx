import { playback } from '../../engine/playback';
import { ensureFontLoaded } from '../../lib/googleFonts';
import { useEditorStore } from '../../store/useEditorStore';
import { useUiStore } from '../../store/useUiStore';
import { ChipGroup } from '../ui/ChipGroup';
import { Tooltip } from '../ui/Tooltip';
import { FontPicker } from './FontPicker';
import { ColorField } from '../ui/ColorField';
import styles from './HandleSection.module.css';

export function HandleSection() {
  const edit = useEditorStore((s) => s.edit);
  const busy = useEditorStore((s) => s.busy);

  if (!edit) return null;

  const brandFont = edit.brandFont || 'DM Sans';
  const brandOpacity = edit.brandOpacity ?? 0.88;
  const brandSize = edit.brandSize ?? 40;
  const brandColor = edit.brandColor || '#ffffff';
  const brandPos = edit.brandPos || 'top';
  const brandShadow = edit.brandShadow !== false;

  const update = (patch: Partial<typeof edit>) => {
    useEditorStore.getState().patchEdit(patch);
    playback.scheduleSave();
  };

  return (
    <>
      <h2>Handle</h2>
      <div className={styles.card}>
        <div className={styles.preview}>
          <span
            style={{
              fontFamily: `"${brandFont}", sans-serif`,
              opacity: brandOpacity,
              fontSize: `${Math.round(Math.max(12, Math.min(28, brandSize * 0.45)))}px`,
              color: brandColor,
              textShadow: brandShadow ? '0 2px 10px rgba(0,0,0,0.85)' : 'none',
            }}
          >
            {edit.brand.trim() || '@yourhandle'}
          </span>
        </div>

        <div className={styles.field}>
          <span>Text</span>
          <Tooltip label="Watermark handle remembered for every reel">
            <input
              type="text"
              maxLength={40}
              placeholder="Your @handle"
              aria-label="Your handle"
              disabled={busy}
              value={edit.brand}
              onChange={(e) => {
                useUiStore.getState().setPref('brand', e.target.value);
                update({ brand: e.target.value });
              }}
            />
          </Tooltip>
        </div>

        <div className={styles.field}>
          <span>Font</span>
          <FontPicker
            value={brandFont}
            disabled={busy}
            className={styles.fontPicker}
            onChange={(font) => {
              useUiStore.getState().setPref('brandFont', font);
              update({ brandFont: font });
              void ensureFontLoaded(font).then(() => playback.paint());
            }}
          />
        </div>

        <div className={styles.field}>
          <span>Opacity</span>
          <div className={styles.sliderRow}>
            <input
              type="range"
              aria-label="Handle opacity"
              min={0.1}
              max={1}
              step={0.01}
              disabled={busy}
              value={brandOpacity}
              onChange={(e) => {
                const val = Number(e.target.value);
                useUiStore.getState().setPref('brandOpacity', val);
                update({ brandOpacity: val });
              }}
            />
            <span className={styles.val}>{Math.round(brandOpacity * 100)}%</span>
          </div>
        </div>

        <div className={styles.field}>
          <span>Size</span>
          <div className={styles.sliderRow}>
            <input
              type="range"
              aria-label="Handle size"
              min={20}
              max={96}
              step={1}
              disabled={busy}
              value={brandSize}
              onChange={(e) => update({ brandSize: Number(e.target.value) })}
            />
            <span className={styles.val}>{Math.round(brandSize)}px</span>
          </div>
        </div>

        <div className={styles.footerRow}>
          <ChipGroup
            items={[
              { value: 'top', label: 'Top' },
              { value: 'bottom', label: 'Bottom' },
            ]}
            value={brandPos}
            disabled={busy}
            onChange={(pos) => update({ brandPos: pos })}
          />
          <Tooltip label="Handle color">
            <label className="check">
              Color
              <ColorField
                label="Handle color"
                disabled={busy}
                value={brandColor}
                onChange={(hex) => update({ brandColor: hex })}
              />
            </label>
          </Tooltip>
          <Tooltip label="Add drop shadow behind handle text">
            <label className="check">
              <input
                type="checkbox"
                disabled={busy}
                checked={brandShadow}
                onChange={(e) => update({ brandShadow: e.target.checked })}
              />
              Shadow
            </label>
          </Tooltip>
        </div>
      </div>
    </>
  );
}
