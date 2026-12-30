import { useEffect, useRef } from 'react';
import { useMessageStore } from '../../store/useMessageStore';
import { Dialog } from '../ui/Dialog';
import styles from './MessageDialog.module.css';

/** Takes the place of the system's own alert and confirm boxes. */
export function MessageDialog() {
  const message = useMessageStore((s) => s.list[0]);
  const answer = useMessageStore((s) => s.answer);
  const okRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!message) return;
    const t = window.setTimeout(() => okRef.current?.focus());
    return () => window.clearTimeout(t);
  }, [message]);

  if (!message) return null;
  return (
    <Dialog open onOpenChange={(open) => !open && answer(false)} title={message.title}>
      <p className={styles.text}>{message.text}</p>
      <div className={styles.buttons}>
        {message.cancel && (
          <button type="button" onClick={() => answer(false)}>
            {message.cancel}
          </button>
        )}
        <button
          ref={okRef}
          type="button"
          className={message.danger ? styles.danger : styles.ok}
          onClick={() => answer(true)}
        >
          {message.ok}
        </button>
      </div>
    </Dialog>
  );
}
