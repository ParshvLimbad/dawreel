import * as Popover from '@radix-ui/react-popover';
import { Eclipse, RotateCcw } from 'lucide-react';
import { useState } from 'react';
import type { TextLayer } from '../../types/project';
import { ColorField } from '../ui/ColorField';
import styles from './TextShadowPopover.module.css';

interface TextShadowPopoverProps {
  item: TextLayer;
  disabled?: boolean;
  onUpdate: (patch: Partial<TextLayer>, record?: boolean) => void;
  onStartEdit: () => void;
}

export function TextShadowPopover({
  item,
  disabled,
  onUpdate,
  onStartEdit,
}: TextShadowPopoverProps) {
  const [open, setOpen] = useState(false);
  const enabled = Boolean(item.shadow);
  const color = item.shadowColor || '#000000';
  const blur = item.shadowBlur ?? 16;
  const offsetX = item.shadowX ?? 0;
  const offsetY = item.shadowY ?? 6;

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className={`sm ${enabled ? 'on' : ''}`}
          aria-pressed={enabled}
          disabled={disabled}
        >
          <Eclipse size={12} strokeWidth={2.25} aria-hidden="true" />
          Shadow
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content data-motion="pop"
          className={styles.content}
          side="bottom"
          align="start"
          sideOffset={4}
          collisionPadding={8}
        >
          <div className={styles.header}>
            <span>Drop shadow</span>
            <button
              type="button"
              className={styles.resetBtn}
              disabled={!enabled && blur === 16 && offsetX === 0 && offsetY === 6}
              onClick={() =>
                onUpdate(
                  { shadow: false, shadowColor: '#000000', shadowBlur: 16, shadowX: 0, shadowY: 6 },
                  true,
                )
              }
            >
              <RotateCcw size={11} strokeWidth={2.25} aria-hidden="true" />
              Reset
            </button>
          </div>

          <div className={styles.toggleRow}>
            <label className="check">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => onUpdate({ shadow: e.target.checked }, true)}
              />
              Enable shadow
            </label>
            <ColorField
              label="Shadow color"
              value={color}
              disabled={!enabled}
              onStart={onStartEdit}
              onChange={(hex) => onUpdate({ shadowColor: hex })}
            />
          </div>

          <div className={styles.sliders}>
            <label className={styles.sliderRow}>
              <span className={styles.lbl}>Blur</span>
              <input
                type="range"
                min={0}
                max={60}
                step={1}
                disabled={!enabled}
                value={blur}
                onFocus={onStartEdit}
                onChange={(e) => onUpdate({ shadowBlur: Number(e.target.value) })}
              />
              <span className={styles.val}>{blur}px</span>
            </label>
            <label className={styles.sliderRow}>
              <span className={styles.lbl}>X</span>
              <input
                type="range"
                min={-30}
                max={30}
                step={1}
                disabled={!enabled}
                value={offsetX}
                onFocus={onStartEdit}
                onChange={(e) => onUpdate({ shadowX: Number(e.target.value) })}
              />
              <span className={styles.val}>{offsetX}px</span>
            </label>
            <label className={styles.sliderRow}>
              <span className={styles.lbl}>Y</span>
              <input
                type="range"
                min={-30}
                max={30}
                step={1}
                disabled={!enabled}
                value={offsetY}
                onFocus={onStartEdit}
                onChange={(e) => onUpdate({ shadowY: Number(e.target.value) })}
              />
              <span className={styles.val}>{offsetY}px</span>
            </label>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
