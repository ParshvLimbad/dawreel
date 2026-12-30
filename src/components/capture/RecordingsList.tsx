import {
  Camera,
  FolderOpen,
  Pencil,
  Smartphone,
  Trash2,
} from 'lucide-react';
import { captureController } from '../../engine/captureController';
import { playback } from '../../engine/playback';
import { clock } from '../../lib/format';
import { ipc } from '../../lib/ipc';
import { useCaptureStore } from '../../store/useCaptureStore';
import { say, sure } from '../../store/useMessageStore';
import { useUiStore } from '../../store/useUiStore';
import { ButtonGroup } from '../ui/ButtonGroup';
import { Tooltip } from '../ui/Tooltip';
import styles from './RecordingsList.module.css';

export function RecordingsList() {
  const reels = useCaptureStore((s) => s.reels);
  const openPhoneShare = useUiStore((s) => s.openPhoneShare);

  if (reels.length === 0) {
    return (
      <ul className={styles.list}>
        <li className={`${styles.card} ${styles.empty}`}>
          <Camera size={32} strokeWidth={1.75} className={styles.emptyIcon} aria-hidden="true" />
          <strong>No recordings yet</strong>
          <span className="hint">Press Record to capture a take.</span>
        </li>
      </ul>
    );
  }

  return (
    <ul className={styles.list}>
      {reels.map((r) => (
        <li key={r.id} className={styles.card} data-motion="open">
          {r.thumb ? <img className={styles.thumb} src={r.thumb} alt="" /> : <span className={styles.thumb} />}
          <span className={`grow ${styles.meta}`}>
            {new Date(r.created).toLocaleString([], {
              day: 'numeric',
              month: 'short',
              hour: '2-digit',
              minute: '2-digit',
            })}
            <small>
              {clock(r.duration)}, {r.output ? 'exported' : 'not exported'}
            </small>
          </span>
          <ButtonGroup className={styles.actions}>
            {r.output && (
              <>
                <Tooltip label="Open exported file">
                  <button type="button" onClick={() => void ipc('reel-show', r.id)}>
                    <FolderOpen size={14} strokeWidth={2} aria-hidden="true" />
                    Show
                  </button>
                </Tooltip>
                <Tooltip label="Send exported reel to your phone">
                  <button
                    type="button"
                    onPointerDown={(e) => {
                      if (e.button === 0) openPhoneShare(r.id);
                    }}
                    onClick={() => openPhoneShare(r.id)}
                  >
                    <Smartphone size={14} strokeWidth={2} aria-hidden="true" />
                    Phone
                  </button>
                </Tooltip>
              </>
            )}
            <Tooltip label="Open in editor">
              <button
                type="button"
                onClick={() => {
                  playback.openEditor(r.id, captureController.closeStream).catch((e: Error) => {
                    void say('Could not open this recording', e.message);
                  });
                }}
              >
                <Pencil size={13} strokeWidth={2} aria-hidden="true" />
                Edit
              </button>
            </Tooltip>
            <Tooltip label="Move recording to Recycle Bin">
              <button
                type="button"
                className={styles.trashBtn}
                aria-label="Remove recording"
                onClick={async () => {
                  const yes = await sure(
                    'Move to Recycle Bin?',
                    'This moves the recording to the Recycle Bin.\n\nReels you already exported to your Videos folder are kept.',
                    'Move',
                    true,
                  );
                  if (yes && (await ipc('reel-trash', r.id))) {
                    await captureController.refreshReels();
                  }
                }}
              >
                <Trash2 size={13} strokeWidth={2} aria-hidden="true" />
              </button>
            </Tooltip>
          </ButtonGroup>
        </li>
      ))}
    </ul>
  );
}
