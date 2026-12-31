import { useUiStore } from '../../store/useUiStore';
import { Dialog } from '../ui/Dialog';
import styles from './AlertDialog.module.css';

export function AlertDialog() {
  const alert = useUiStore((s) => s.alert);
  const closeAlert = useUiStore((s) => s.closeAlert);

  if (!alert) return null;

  const actions =
    alert.actions && alert.actions.length > 0
      ? alert.actions
      : [{ label: 'OK', tone: 'primary' as const }];

  return (
    <Dialog
      open={Boolean(alert)}
      onOpenChange={(open) => {
        if (!open) closeAlert();
      }}
      title={alert.title}
      className={styles.dialog}
    >
      {alert.message && <p className={styles.message}>{alert.message}</p>}
      <div className={styles.actions}>
        {actions.map((action, idx) => {
          const toneClass =
            action.tone === 'danger'
              ? styles.danger
              : action.tone === 'primary'
                ? styles.primary
                : styles.neutral;
          return (
            <button
              key={idx}
              type="button"
              className={`${styles.actionBtn} ${toneClass}`}
              onClick={() => {
                closeAlert();
                action.onClick?.();
              }}
            >
              {action.label}
            </button>
          );
        })}
      </div>
    </Dialog>
  );
}
