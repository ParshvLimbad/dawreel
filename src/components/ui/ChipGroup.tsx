import { Check } from 'lucide-react';

export interface ChipOption<T extends string | number | boolean> {
  value: T;
  label: string;
  disabled?: boolean;
}

interface ChipGroupProps<T extends string | number | boolean> {
  items: ReadonlyArray<ChipOption<T>>;
  value: T | null;
  onChange: (value: T) => void;
  className?: string;
  disabled?: boolean;
}

export function ChipGroup<T extends string | number | boolean>({
  items,
  value,
  onChange,
  className,
  disabled,
}: ChipGroupProps<T>) {
  return (
    <div className={className ? `chips ${className}` : 'chips'}>
      {items.map((item) => {
        const on = value !== null && item.value === value;
        return (
          <button
            key={String(item.value)}
            type="button"
            className={on ? 'chip-btn on' : 'chip-btn'}
            aria-pressed={on}
            disabled={disabled || item.disabled}
            onClick={() => onChange(item.value)}
          >
            <Check
              size={12}
              strokeWidth={2.5}
              aria-hidden="true"
              className="chip-check"
            />
            {item.label}
          </button>
        );
      })}
    </div>
  );
}
