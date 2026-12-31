import { ArrowLeft, ArrowUpCircle, Image, Settings, Upload } from 'lucide-react';
import { useEffect, useState } from 'react';
import { captureController } from '../../engine/captureController';
import { playback } from '../../engine/playback';
import { ipc, isMac } from '../../lib/ipc';
import { useEditorStore } from '../../store/useEditorStore';
import { useUiStore } from '../../store/useUiStore';
import { Tooltip } from '../ui/Tooltip';
import styles from './TitleBar.module.css';

export function TitleBar() {
  const view = useUiStore((s) => s.view);
  const title = useUiStore((s) => s.title);
  const updateVersion = useUiStore((s) => s.updateVersion);
  const setSettingsOpen = useUiStore((s) => s.setSettingsOpen);
  const setExportOpen = useUiStore((s) => s.setExportOpen);

  const edit = useEditorStore((s) => s.edit);
  const editorBusy = useEditorStore((s) => s.busy);
  const exportPct = useEditorStore((s) => s.exportPct);
  const [isMaximized, setIsMaximized] = useState(false);

  useEffect(() => {
    if (view !== 'editor') {
      setIsMaximized(false);
      return;
    }
    const syncMax = () => {
      void ipc('win-is-max').then((m) => setIsMaximized(Boolean(m)));
    };
    syncMax();
    window.addEventListener('resize', syncMax);
    return () => window.removeEventListener('resize', syncMax);
  }, [view]);

  const toggleMaximize = async () => {
    if (view !== 'editor') return;
    const next = await ipc('win-max');
    setIsMaximized(Boolean(next));
  };

  const handleClose = async () => {
    if (useEditorStore.getState().busy || captureController.isBusyOrRecording()) {
      useUiStore.getState().setNote({ text: 'Stop the recording first.' });
      return;
    }
    await playback.saveEditNow();
    await ipc('win-close');
  };

  return (
    <header
      className={`${styles.header} ${view === 'editor' ? styles.headerEditor : ''}`}
      onMouseDown={(e) => {
        // The Mac web view does not know draggable title bars.
        if (!isMac() || e.button !== 0 || e.detail > 1) return;
        if ((e.target as HTMLElement).closest('button, [role="combobox"], input, select')) return;
        void ipc('win-drag');
      }}
      onDoubleClick={(e) => {
        if (view !== 'editor') return;
        const target = e.target as HTMLElement;
        if (target.closest('button, [role="combobox"], input, select')) return;
        void toggleMaximize();
      }}
    >
      {view === 'editor' && (
        <Tooltip label="Return to recordings">
          <button
            type="button"
            className={styles.backBtn}
            disabled={editorBusy}
            onClick={() => {
              void playback.closeEditor(
                () => ipc('start-capture').then(() => undefined),
                () => captureController.refreshReels(),
              );
            }}
          >
            <ArrowLeft size={14} strokeWidth={2.25} aria-hidden="true" />
            Back
          </button>
        </Tooltip>
      )}
      <h1 className={styles.title}>{title}</h1>
      <span className="grow" />

      {view === 'editor' && edit && (
        <div className={styles.editorActions}>
          <Tooltip label="Save current frame as a PNG cover image">
            <button
              type="button"
              className={styles.barBtn}
              disabled={editorBusy}
              onClick={() => {
                playback.saveCover().catch((e: Error) => {
                  useUiStore.getState().setStatus(e.message);
                });
              }}
            >
              <Image size={14} strokeWidth={2} aria-hidden="true" />
              Save cover
            </button>
          </Tooltip>
          <Tooltip label={exportPct !== null ? 'View export progress' : 'Choose export options and render MP4'}>
            <button
              type="button"
              className={`accent ${styles.exportBtn}`}
              onClick={() => {
                useEditorStore.getState().setExportResult(null);
                useEditorStore.getState().setExportError('');
                setExportOpen(true);
              }}
            >
              <Upload size={14} strokeWidth={2.25} aria-hidden="true" />
              {exportPct !== null ? `Exporting ${exportPct}%` : 'Export reel'}
            </button>
          </Tooltip>
        </div>
      )}

      {view === 'capture' && updateVersion && (
        <Tooltip label={`DawReel ${updateVersion} is out. Open download page.`}>
          <button
            type="button"
            className={`accent ${styles.update}`}
            onClick={() => void ipc('update-open')}
          >
            <ArrowUpCircle size={15} strokeWidth={2.25} aria-hidden="true" />
            Update available
          </button>
        </Tooltip>
      )}
      <Tooltip label="Settings">
        <button
          type="button"
          className={styles.settingsBtn}
          aria-label="Settings"
          onPointerDown={(e) => {
            if (e.button === 0) setSettingsOpen(true);
          }}
          onClick={() => setSettingsOpen(true)}
        >
          <Settings size={14} strokeWidth={2} aria-hidden="true" />
        </button>
      </Tooltip>
      <div className={styles.winControls}>
        <Tooltip label="Minimize window">
          <button
            type="button"
            className={styles.winBtn}
            aria-label="Minimize"
            onClick={() => void ipc('win-min')}
          >
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
              <path d="M0 5.5h10" stroke="currentColor" strokeWidth="1" />
            </svg>
          </button>
        </Tooltip>
        {view === 'editor' && (
          <Tooltip label={isMaximized ? 'Restore window' : 'Maximize window'}>
            <button
              type="button"
              className={styles.winBtn}
              aria-label={isMaximized ? 'Restore' : 'Maximize'}
              onClick={() => void toggleMaximize()}
            >
              {isMaximized ? (
                <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
                  <path
                    d="M2.5 2.5V0.5h7v7H7.5M0.5 2.5h7v7h-7z"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1"
                  />
                </svg>
              ) : (
                <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
                  <rect
                    x="0.5"
                    y="0.5"
                    width="9"
                    height="9"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1"
                  />
                </svg>
              )}
            </button>
          </Tooltip>
        )}
        <Tooltip label="Close DawReel">
          <button
            type="button"
            className={`${styles.winBtn} ${styles.close}`}
            aria-label="Close"
            onClick={() => void handleClose()}
          >
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
              <path d="M0.5 0.5l9 9M9.5 0.5l-9 9" stroke="currentColor" strokeWidth="1" />
            </svg>
          </button>
        </Tooltip>
      </div>
    </header>
  );
}
