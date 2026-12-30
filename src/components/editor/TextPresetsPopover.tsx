import * as Popover from '@radix-ui/react-popover';
import { Bookmark, Plus, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ensureFontLoaded } from '../../lib/googleFonts';
import {
  deleteUserPreset,
  getAllPresets,
  saveUserPreset,
  type TextPreset,
} from '../../lib/textPresets';
import type { TextLayer } from '../../types/project';
import styles from './TextPresetsPopover.module.css';

interface TextPresetsPopoverProps {
  currentItem: TextLayer;
  disabled?: boolean;
  onApply: (style: TextPreset['style']) => void;
  onFontReady?: () => void;
}

export function TextPresetsPopover({
  currentItem,
  disabled,
  onApply,
  onFontReady,
}: TextPresetsPopoverProps) {
  const [open, setOpen] = useState(false);
  const [presets, setPresets] = useState<TextPreset[]>(() => getAllPresets());
  const [name, setName] = useState('');

  useEffect(() => {
    if (open) setPresets(getAllPresets());
  }, [open]);

  const handleSave = () => {
    if (!name.trim()) return;
    saveUserPreset(name, currentItem);
    setPresets(getAllPresets());
    setName('');
  };

  const handleApply = async (preset: TextPreset) => {
    onApply(JSON.parse(JSON.stringify(preset.style)) as TextPreset['style']);
    setOpen(false);
    if (preset.style.font) {
      const ok = await ensureFontLoaded(preset.style.font, preset.style.weight ?? 700);
      if (ok) onFontReady?.();
    }
  };

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" className="sm" disabled={disabled}>
          <Bookmark size={12} strokeWidth={2.25} aria-hidden="true" />
          Presets
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content data-motion="pop"
          className={styles.content}
          side="bottom"
          align="end"
          sideOffset={4}
          collisionPadding={8}
        >
          <div className={styles.header}>
            <span>Text presets</span>
            <span className="hint">{presets.length}</span>
          </div>

          <div className={styles.list}>
            {presets.map((p) => {
              const isBox = (p.style.style || 'Outline').endsWith('box');
              const bg = isBox
                ? p.style.boxColor || (p.style.style === 'Dark box' ? '#10130f' : '#ffffff')
                : '#10130f';
              const fg = p.style.color || (p.style.style === 'Light box' ? '#14180a' : '#ffffff');
              return (
                <div key={p.id} className={styles.row}>
                  <button
                    type="button"
                    className={styles.presetBtn}
                    onClick={() => void handleApply(p)}
                  >
                    <span className={styles.swatch} style={{ background: bg, color: fg }}>
                      Aa
                    </span>
                    <span className={styles.name}>{p.name}</span>
                  </button>
                  {!p.builtin && (
                    <button
                      type="button"
                      className={styles.delBtn}
                      aria-label={`Delete preset ${p.name}`}
                      onClick={() => {
                        deleteUserPreset(p.id);
                        setPresets(getAllPresets());
                      }}
                    >
                      <Trash2 size={13} strokeWidth={2} aria-hidden="true" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          <form
            className={styles.saveForm}
            onSubmit={(e) => {
              e.preventDefault();
              handleSave();
            }}
          >
            <input
              type="text"
              className={styles.saveInput}
              placeholder="Save current style…"
              maxLength={32}
              aria-label="Preset name"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <button
              type="submit"
              className={`accent ${styles.saveBtn}`}
              disabled={!name.trim()}
            >
              <Plus size={12} strokeWidth={2.5} aria-hidden="true" />
              Save
            </button>
          </form>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
