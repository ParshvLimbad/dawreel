import * as Popover from '@radix-ui/react-popover';
import {
  Camera,
  FolderOpen,
  MoreVertical,
  Pencil,
  Smartphone,
  Trash2,
} from 'lucide-react';
import { useState } from 'react';
import { captureController } from '../../engine/captureController';
import { playback } from '../../engine/playback';
import { clock } from '../../lib/format';
import { ipc } from '../../lib/ipc';
import { useCaptureStore } from '../../store/useCaptureStore';
import { useUiStore } from '../../store/useUiStore';
import type { ReelSummary } from '../../types/project';
import { Tooltip } from '../ui/Tooltip';
import styles from './RecordingsList.module.css';

function openReel(id: string) {
  playback.openEditor(id, captureController.closeStream).catch((e: Error) => {
    useUiStore.getState().showAlert({
      title: 'Could not open recording',
      message: e.message || 'An unexpected error occurred.',
      actions: [{ label: 'OK', tone: 'primary' }],
    });
  });
}

function RecordingRow({ reel }: { reel: ReelSummary }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const openPhoneShare = useUiStore((s) => s.openPhoneShare);

  const label = new Date(reel.created).toLocaleString([], {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });

  return (
    <li className={`${styles.card} ${menuOpen ? styles.cardActive : ''}`}>
      <button
        type="button"
        className={styles.rowBtn}
        onClick={() => openReel(reel.id)}
      >
        <img className={styles.thumb} src={reel.thumb || ''} alt="" />
        <span className={styles.meta}>
          <span className={styles.title}>{label}</span>
          <small className={styles.sub}>
            {clock(reel.duration)} · {reel.output ? 'exported' : 'not exported'}
          </small>
        </span>
      </button>

      <Popover.Root open={menuOpen} onOpenChange={setMenuOpen}>
        <Tooltip label="More actions">
          <Popover.Trigger asChild>
            <button
              type="button"
              className={styles.moreBtn}
              aria-label={`Actions for ${label}`}
            >
              <MoreVertical size={15} strokeWidth={2} aria-hidden="true" />
            </button>
          </Popover.Trigger>
        </Tooltip>
        <Popover.Portal>
          <Popover.Content
            className={styles.menu}
            side="bottom"
            align="end"
            sideOffset={4}
            collisionPadding={8}
          >
            <button
              type="button"
              className={styles.menuItem}
              onClick={() => {
                setMenuOpen(false);
                openReel(reel.id);
              }}
            >
              <Pencil size={13} strokeWidth={2} aria-hidden="true" />
              Edit
            </button>
            {reel.output && (
              <>
                <button
                  type="button"
                  className={styles.menuItem}
                  onClick={() => {
                    setMenuOpen(false);
                    void ipc('reel-show', reel.id);
                  }}
                >
                  <FolderOpen size={13} strokeWidth={2} aria-hidden="true" />
                  Show file
                </button>
                <button
                  type="button"
                  className={styles.menuItem}
                  onClick={() => {
                    setMenuOpen(false);
                    openPhoneShare(reel.id);
                  }}
                >
                  <Smartphone size={13} strokeWidth={2} aria-hidden="true" />
                  Send to phone
                </button>
              </>
            )}
            <div className={styles.menuSep} role="separator" />
            <button
              type="button"
              className={`${styles.menuItem} ${styles.menuDanger}`}
              onClick={() => {
                setMenuOpen(false);
                useUiStore.getState().showAlert({
                  title: 'Delete recording?',
                  message: `Move "${label}" to the Recycle Bin?`,
                  actions: [
                    {
                      label: 'Move to Recycle Bin',
                      tone: 'danger',
                      onClick: () => {
                        void ipc('reel-trash', reel.id).then((ok) => {
                          if (ok) void captureController.refreshReels();
                        });
                      },
                    },
                    { label: 'Cancel', tone: 'default' },
                  ],
                });
              }}
            >
              <Trash2 size={13} strokeWidth={2} aria-hidden="true" />
              Delete
            </button>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </li>
  );
}

export function RecordingsList() {
  const reels = useCaptureStore((s) => s.reels);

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
        <RecordingRow key={r.id} reel={r} />
      ))}
    </ul>
  );
}
