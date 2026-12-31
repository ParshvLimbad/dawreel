import * as SelectPrimitive from '@radix-ui/react-select';
import { Check, ChevronDown } from 'lucide-react';
import styles from './Select.module.css';

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

interface SelectProps {
  value: string;
  options: ReadonlyArray<SelectOption>;
  onValueChange: (value: string) => void;
  ariaLabel: string;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  compact?: boolean;
}

const EMPTY_SENTINEL = '__dawreel_empty__';

export function Select({
  value,
  options,
  onValueChange,
  ariaLabel,
  placeholder,
  disabled,
  className,
  compact,
}: SelectProps) {
  const safeVal = value === '' ? EMPTY_SENTINEL : value;
  const triggerClass = [styles.trigger, className].filter(Boolean).join(' ');

  return (
    <SelectPrimitive.Root
      value={safeVal}
      onValueChange={(v) => onValueChange(v === EMPTY_SENTINEL ? '' : v)}
      disabled={disabled}
    >
      <SelectPrimitive.Trigger
        className={triggerClass}
        aria-label={ariaLabel}
        style={compact ? { borderRadius: 'var(--r-sm)' } : undefined}
      >
        <span className={styles.label}>
          <SelectPrimitive.Value placeholder={placeholder} />
        </span>
        <SelectPrimitive.Icon className={styles.icon}>
          <ChevronDown size={12} strokeWidth={2.25} aria-hidden="true" />
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Content
          data-motion="pop"
          className={styles.content}
          position="popper"
          sideOffset={4}
          collisionPadding={8}
        >
          <SelectPrimitive.Viewport className={styles.viewport}>
            {options.map((opt) => {
              const itemVal = opt.value === '' ? EMPTY_SENTINEL : opt.value;
              return (
                <SelectPrimitive.Item
                  key={itemVal}
                  value={itemVal}
                  disabled={opt.disabled}
                  className={styles.item}
                >
                  <span className={styles.indicator}>
                    <SelectPrimitive.ItemIndicator>
                      <Check size={12} strokeWidth={2.5} aria-hidden="true" />
                    </SelectPrimitive.ItemIndicator>
                  </span>
                  <SelectPrimitive.ItemText className={styles.text}>
                    {opt.label}
                  </SelectPrimitive.ItemText>
                </SelectPrimitive.Item>
              );
            })}
          </SelectPrimitive.Viewport>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
}
