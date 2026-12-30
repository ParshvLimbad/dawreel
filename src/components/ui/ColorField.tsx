import * as Popover from '@radix-ui/react-popover';
import { useState } from 'react';
import { hexToHsv, hsvToHex, readHex, type Hsv } from '../../lib/color';
import { clamp } from '../../lib/format';
import styles from './ColorField.module.css';

const SWATCHES = ['#ffffff', '#000000', '#d4f94e', '#8cff00', '#3577f1', '#ff5b5b', '#ffae04', '#ff7ad9'];

interface ColorFieldProps {
  label: string;
  value: string;
  disabled?: boolean;
  className?: string;
  /** Before the first change, to remember where undo should go back to. */
  onStart?: () => void;
  onChange: (hex: string) => void;
}

export function ColorField({ label, value, disabled, className = '', onStart, onChange }: ColorFieldProps) {
  // Kept apart from the value: black and grey have no hue of their own to go back to.
  const [hsv, setHsv] = useState<Hsv>({ h: 0, s: 0, v: 1 });
  const [typed, setTyped] = useState('');

  const pick = (next: Hsv) => {
    setHsv(next);
    setTyped(hsvToHex(next));
    onChange(hsvToHex(next));
  };
  const pickHex = (hex: string) => {
    const next = hexToHsv(hex);
    setHsv(next.s ? next : { ...next, h: hsv.h });
    onChange(hex);
  };
  const pickAt = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    pick({ h: hsv.h, s: clamp((e.clientX - r.left) / r.width, 0, 1), v: 1 - clamp((e.clientY - r.top) / r.height, 0, 1) });
  };

  return (
    <Popover.Root
      onOpenChange={(open) => {
        if (!open) return;
        onStart?.();
        setHsv(hexToHsv(value));
        setTyped(value);
      }}
    >
      <Popover.Trigger asChild>
        <button type="button" className={`${styles.trigger} ${className}`} aria-label={label} disabled={disabled}>
          <span style={{ background: value }} />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content data-motion="pop"
          className={styles.content}
          sideOffset={4}
          collisionPadding={8}
          aria-label={label}
          // What happens in here is not for the row, tooltip or shortcuts behind it.
          onPointerMove={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.nativeEvent.stopPropagation()}
        >
          <div
            className={styles.field}
            style={{ backgroundColor: `hsl(${hsv.h} 100% 50%)` }}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              pickAt(e);
            }}
            onPointerMove={(e) => e.currentTarget.hasPointerCapture(e.pointerId) && pickAt(e)}
          >
            <span className={styles.dot} style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%` }} />
          </div>
          <input
            type="range"
            className={styles.hue}
            aria-label="Hue"
            min={0}
            max={360}
            value={hsv.h}
            onChange={(e) => pick({ ...hsv, h: Number(e.target.value) })}
          />
          <div className={styles.swatches}>
            {SWATCHES.map((hex) => (
              <button
                key={hex}
                type="button"
                aria-label={hex}
                className={hex === value ? styles.current : ''}
                style={{ background: hex }}
                onClick={() => {
                  setTyped(hex);
                  pickHex(hex);
                }}
              />
            ))}
          </div>
          <input
            type="text"
            className={styles.hex}
            aria-label="Hex color"
            spellCheck={false}
            maxLength={7}
            value={typed}
            onChange={(e) => {
              setTyped(e.target.value);
              const hex = readHex(e.target.value);
              if (hex) pickHex(hex);
            }}
            onBlur={() => setTyped(value)}
          />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
