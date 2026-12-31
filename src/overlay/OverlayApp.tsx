import {
  CircleDot,
  Maximize2,
  Move,
  Pause,
  Play,
  RotateCcw,
  Square,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ipcOn, ipcSend, words } from '../lib/ipc';
import type { OverlayLayoutState, RecordingOverlayState } from '../types/project';
import styles from './OverlayApp.module.css';

export function OverlayApp() {
  const rootRef = useRef<HTMLDivElement>(null);
  const prevRecOnRef = useRef(false);
  const [layout, setLayout] = useState<OverlayLayoutState>({ side: 'below', left: 0, width: 200 });
  const [burst, setBurst] = useState<{ kind: 'start' | 'stop'; key: number } | null>(null);
  const [rec, setRec] = useState<RecordingOverlayState>({
    on: false,
    paused: false,
    count: 0,
    time: '',
    undo: false,
  });

  useEffect(() => {
    const prev = prevRecOnRef.current;
    prevRecOnRef.current = rec.on;
    if (prev !== rec.on) {
      const kind = rec.on ? 'start' : 'stop';
      const key = Date.now();
      setBurst({ kind, key });
      const timer = window.setTimeout(() => {
        setBurst((cur) => (cur?.key === key ? null : cur));
      }, 520);
      return () => window.clearTimeout(timer);
    }
  }, [rec.on]);

  const reportHot = useCallback(() => {
    const root = rootRef.current;
    if (!root) return;
    const boxes = [...root.querySelectorAll<HTMLElement>('[data-hot]')]
      .filter((n) => n.offsetParent !== null)
      .map((n) => {
        const r = n.getBoundingClientRect();
        return [r.left, r.top, r.right, r.bottom] as [number, number, number, number];
      });
    ipcSend('overlay-hot', boxes);
  }, []);

  useEffect(() => {
    const unLayout = ipcOn('overlay-layout', (next) => {
      setLayout(next);
      requestAnimationFrame(reportHot);
    });
    const unRec = ipcOn('recording', (next) => {
      setRec(next);
      requestAnimationFrame(reportHot);
    });
    window.addEventListener('resize', reportHot);
    reportHot();
    return () => {
      unLayout();
      unRec();
      window.removeEventListener('resize', reportHot);
    };
  }, [reportHot]);

  useEffect(() => {
    requestAnimationFrame(reportHot);
  }, [layout, rec, reportHot]);

  const [tip, setTip] = useState('');
  const tipTimer = useRef(0);
  const hideTip = () => {
    window.clearTimeout(tipTimer.current);
    setTip('');
  };

  const startDrag = (mode: 'move' | 'size') => (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    ipcSend('overlay-drag', mode);
  };
  const endDrag = () => ipcSend('overlay-drag', null);

  // Drawn here, on the side of the frame, because the system's own hover tips do not match the app.
  const hint = (text: string) => ({
    onPointerEnter: () => {
      window.clearTimeout(tipTimer.current);
      tipTimer.current = window.setTimeout(() => {
        setTip(text);
        // The frame lets the mouse through next to its buttons, so leaving can go unnoticed.
        tipTimer.current = window.setTimeout(() => setTip(''), 4000);
      }, 500);
    },
    onPointerLeave: hideTip,
    onPointerDownCapture: hideTip,
  });

  const rootClasses = [
    styles.root,
    rec.on && styles.rec,
    rec.paused && styles.paused,
    layout.side === 'above' && styles.above,
    layout.side === 'inside' && styles.inside,
  ]
    .filter(Boolean)
    .join(' ');

  const recLabel = rec.count
    ? `Starting in ${rec.count}`
    : rec.on
      ? `${rec.paused ? 'Finish' : 'Stop'} ${rec.time}`
      : 'Record';

  return (
    <div ref={rootRef} className={rootClasses} onContextMenu={(e) => e.preventDefault()}>
      <div
        className={styles.frame}
        style={{
          marginLeft: `${layout.left + 2}px`,
          width: `${Math.max(0, layout.width - 4)}px`,
        }}
      >
        {burst && (
          <div
            key={burst.key}
            className={`${styles.burstRing} ${burst.kind === 'start' ? styles.burstStart : styles.burstStop}`}
            aria-hidden="true"
          />
        )}
      </div>
      <div className={styles.bar}>
        {tip && (
          <div className={styles.tip} data-motion="fade" role="tooltip">
            {tip}
          </div>
        )}
        {(!rec.on || rec.paused) && (
          <div
            data-hot
            className={`${styles.btn} ${styles.move}`}
            {...hint('Drag to move frame')}
            onPointerDown={startDrag('move')}
            onPointerUp={endDrag}
            onLostPointerCapture={endDrag}
          >
            <Move size={12} strokeWidth={2.25} aria-hidden="true" />
            Move
          </div>
        )}
        <button
          type="button"
          data-hot
          className={`${styles.btn} ${styles.recBtn}`}
          {...hint(words('Start or stop recording (Ctrl+Shift+F9)'))}
          onClick={() => ipcSend('overlay-press', 'record')}
        >
          {rec.on && !rec.paused ? (
            <Square size={12} fill="currentColor" strokeWidth={2} aria-hidden="true" />
          ) : (
            <CircleDot size={12} strokeWidth={2.25} aria-hidden="true" />
          )}
          {recLabel}
        </button>
        {rec.on && (
          <button
            type="button"
            data-hot
            className={styles.btn}
            {...hint(words('Pause or resume (Ctrl+Shift+F8)'))}
            onClick={() => ipcSend('overlay-press', 'pause')}
          >
            {rec.paused ? (
              <Play size={12} fill="currentColor" strokeWidth={2} aria-hidden="true" />
            ) : (
              <Pause size={12} fill="currentColor" strokeWidth={2} aria-hidden="true" />
            )}
            {rec.paused ? 'Record more' : 'Pause'}
          </button>
        )}
        {rec.paused && rec.undo && (
          <button
            type="button"
            data-hot
            className={styles.btn}
            {...hint('Discard the last paused part')}
            onClick={() => ipcSend('overlay-press', 'undo')}
          >
            <RotateCcw size={12} strokeWidth={2.25} aria-hidden="true" />
            Undo part
          </button>
        )}
        {!rec.on && (
          <div
            data-hot
            className={`${styles.btn} ${styles.size}`}
            {...hint('Drag to resize frame')}
            onPointerDown={startDrag('size')}
            onPointerUp={endDrag}
            onLostPointerCapture={endDrag}
          >
            <Maximize2 size={12} strokeWidth={2.25} aria-hidden="true" />
            Resize
          </div>
        )}
      </div>
    </div>
  );
}
