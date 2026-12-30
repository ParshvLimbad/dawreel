import * as TabsPrimitive from '@radix-ui/react-tabs';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { glide, gsap, still } from '../../lib/motion';
import styles from './Tabs.module.css';

export interface TabItem {
  value: string;
  label: string;
  content: ReactNode;
}

interface TabsProps {
  items: ReadonlyArray<TabItem>;
  defaultValue?: string;
  ariaLabel: string;
}

export function Tabs({ items, defaultValue, ariaLabel }: TabsProps) {
  const barRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const hasMeasuredRef = useRef(false);
  const hasMeasuredIndRef = useRef(false);

  const [active, setActive] = useState(defaultValue ?? items[0]?.value ?? '');
  const [overflow, setOverflow] = useState(false);
  const [atStart, setAtStart] = useState(true);
  const [atEnd, setAtEnd] = useState(true);
  const panelsRef = useRef<HTMLDivElement>(null);
  const indRef = useRef<HTMLSpanElement>(null);
  const [hoveringActive, setHoveringActive] = useState(false);

  const updateScroll = useCallback(() => {
    const bar = barRef.current;
    if (!bar) return;
    const over = bar.scrollWidth > bar.clientWidth + 1;
    setOverflow(over);
    setAtStart(bar.scrollLeft <= 1);
    setAtEnd(bar.scrollLeft + bar.clientWidth >= bar.scrollWidth - 1);
  }, []);

  const updateIndicator = useCallback(() => {
    const el = tabRefs.current.get(active);
    if (!el) return;
    const left = el.offsetLeft;
    const width = el.offsetWidth;
    if (width > 0) {
      glide(indRef.current, { x: left, width }, !hasMeasuredIndRef.current);
      hasMeasuredIndRef.current = true;
    }
  }, [active]);

  useEffect(() => {
    updateScroll();
    const bar = barRef.current;
    if (!bar) return;
    const ro = new ResizeObserver(() => {
      updateScroll();
      updateIndicator();
    });
    ro.observe(bar);
    return () => ro.disconnect();
  }, [updateScroll, updateIndicator, items.length]);

  useLayoutEffect(() => {
    updateIndicator();
  }, [updateIndicator]);

  useLayoutEffect(() => {
    const node = measureRef.current;
    if (!node) return;
    const next = node.offsetHeight;
    if (next > 0) {
      glide(panelsRef.current, { height: next }, !hasMeasuredRef.current);
      if (hasMeasuredRef.current && !still()) {
        gsap.from(node.querySelectorAll('[data-state="active"] > *'), {
          y: 6,
          opacity: 0,
          duration: 0.25,
          ease: 'power3.out',
          stagger: 0.02,
          clearProps: 'transform,opacity',
        });
      }
      hasMeasuredRef.current = true;
    }
  }, [active]);

  useEffect(() => {
    const node = measureRef.current;
    if (!node) return;
    const ro = new ResizeObserver(() => {
      const next = node.offsetHeight;
      if (next > 0) glide(panelsRef.current, { height: next });
    });
    ro.observe(node);
    return () => ro.disconnect();
  }, []);

  const fadeClass = overflow
    ? !atStart && !atEnd
      ? styles.fadeBoth
      : !atStart
        ? styles.fadeLeft
        : !atEnd
          ? styles.fadeRight
          : ''
    : '';

  const indicatorClass = [
    styles.indicator,
    hoveringActive && styles.indicatorDim,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <TabsPrimitive.Root
      value={active}
      onValueChange={(next) => {
        setActive(next);
        setHoveringActive(false);
      }}
    >
      <div className={styles.wrap}>
        {overflow && (
          <button
            type="button"
            className={styles.scrollBtn}
            aria-label="Scroll tabs left"
            disabled={atStart}
            onClick={() => {
              if (barRef.current) barRef.current.scrollLeft -= 96;
              updateScroll();
            }}
          >
            <ChevronLeft size={12} strokeWidth={2.25} aria-hidden="true" />
          </button>
        )}
        <TabsPrimitive.List
          ref={barRef}
          className={fadeClass ? `${styles.bar} ${fadeClass}` : styles.bar}
          aria-label={ariaLabel}
          onScroll={updateScroll}
        >
          <span ref={indRef} className={indicatorClass} aria-hidden="true" />
          {items.map((item) => {
            const isActive = item.value === active;
            return (
              <TabsPrimitive.Trigger
                key={item.value}
                ref={(node) => {
                  if (node) tabRefs.current.set(item.value, node);
                  else tabRefs.current.delete(item.value);
                }}
                value={item.value}
                className={styles.tab}
                onPointerEnter={() => {
                  if (isActive) setHoveringActive(true);
                }}
                onPointerLeave={() => {
                  if (isActive) setHoveringActive(false);
                }}
                onClick={(e) => {
                  setHoveringActive(true);
                  e.currentTarget.scrollIntoView({ behavior: 'auto', inline: 'nearest', block: 'nearest' });
                }}
              >
                {item.label}
              </TabsPrimitive.Trigger>
            );
          })}
        </TabsPrimitive.List>
        {overflow && (
          <button
            type="button"
            className={styles.scrollBtn}
            aria-label="Scroll tabs right"
            disabled={atEnd}
            onClick={() => {
              if (barRef.current) barRef.current.scrollLeft += 96;
              updateScroll();
            }}
          >
            <ChevronRight size={12} strokeWidth={2.25} aria-hidden="true" />
          </button>
        )}
      </div>
      <div ref={panelsRef} className={styles.panels}>
        <div ref={measureRef} className={styles.measure}>
          {items.map((item) => (
            <TabsPrimitive.Content key={item.value} value={item.value} className={styles.panel}>
              {item.content}
            </TabsPrimitive.Content>
          ))}
        </div>
      </div>
    </TabsPrimitive.Root>
  );
}
