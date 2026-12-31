import * as TooltipPrimitive from '@radix-ui/react-tooltip';
import type { ReactElement } from 'react';
import { words } from '../../lib/ipc';
import styles from './Tooltip.module.css';

export function TooltipProvider({ children }: { children: ReactElement }) {
  return (
    <TooltipPrimitive.Provider delayDuration={400} skipDelayDuration={0}>
      {children}
    </TooltipPrimitive.Provider>
  );
}

interface TooltipProps {
  label: string;
  children: ReactElement;
  side?: 'top' | 'bottom' | 'left' | 'right';
}

export function Tooltip({ label, children, side = 'bottom' }: TooltipProps) {
  if (!label) return children;
  return (
    <TooltipPrimitive.Root>
      <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content
          data-motion="pop"
          className={styles.content}
          side={side}
          sideOffset={6}
          collisionPadding={8}
        >
          {words(label)}
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );
}
