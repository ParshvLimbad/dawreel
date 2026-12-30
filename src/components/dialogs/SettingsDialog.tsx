import {
  AlertCircle,
  ArrowUpCircle,
  AudioWaveform,
  CheckCircle2,
  RefreshCw,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { playback } from '../../engine/playback';
import { checkUpdate } from '../../engine/update';
import { ensureFontLoaded } from '../../lib/googleFonts';
import type { AppPrefs } from '../../lib/settings';
import { ipc, isMac, words } from '../../lib/ipc';
import { useEditorStore } from '../../store/useEditorStore';
import { useUiStore } from '../../store/useUiStore';
import { FontPicker } from '../editor/FontPicker';
import { applyAnimations } from '../../lib/motion';
import { applyTheme } from '../../lib/theme';
import { ChipGroup } from '../ui/ChipGroup';
import { Dialog } from '../ui/Dialog';
import { Tabs } from '../ui/Tabs';
import { Tooltip } from '../ui/Tooltip';
import styles from './SettingsDialog.module.css';

type UpdateState = 'idle' | 'checking' | 'up-to-date' | 'available' | 'error';

export function SettingsDialog() {
  const open = useUiStore((s) => s.settingsOpen);
  const setOpen = useUiStore((s) => s.setSettingsOpen);
  const prefs = useUiStore((s) => s.prefs);
  const setPref = useUiStore((s) => s.setPref);
  const version = useUiStore((s) => s.version);
  const updateVersion = useUiStore((s) => s.updateVersion);
  const setUpdateVersion = useUiStore((s) => s.setUpdateVersion);

  const [updateState, setUpdateState] = useState<UpdateState>(
    updateVersion ? 'available' : 'idle',
  );

  useEffect(() => {
    if (updateVersion && updateState === 'idle') {
      setUpdateState('available');
    }
  }, [updateVersion, updateState]);

  useEffect(() => {
    if (open && prefs.brandFont) {
      void ensureFontLoaded(prefs.brandFont, 700);
    }
  }, [open, prefs.brandFont]);

  const handleCheckUpdates = async () => {
    if (updateState === 'checking') return;
    setUpdateState('checking');
    const res = await checkUpdate(version, isMac());
    if (res.status === 'available') {
      setUpdateVersion(res.version);
      setUpdateState('available');
    } else if (res.status === 'up-to-date') {
      setUpdateVersion('');
      setUpdateState('up-to-date');
    } else {
      setUpdateState('error');
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen} title="Settings">
      <Tabs
        ariaLabel="Settings sections"
        defaultValue="window"
        items={[
          {
            value: 'window',
            label: 'Window',
            content: (
              <>
                <div className={styles.field}>
                  <span>Theme</span>
                  <ChipGroup<AppPrefs['theme']>
                    items={[
                      { value: 'dark', label: 'Dark' },
                      { value: 'light', label: 'Light' },
                      { value: 'system', label: 'System' },
                    ]}
                    value={prefs.theme}
                    onChange={(theme) => {
                      setPref('theme', theme);
                      applyTheme(theme);
                    }}
                  />
                </div>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={prefs.animations}
                    onChange={(e) => {
                      setPref('animations', e.target.checked);
                      applyAnimations(e.target.checked);
                    }}
                  />
                  Smooth animations
                </label>
                <Tooltip label="Exclude the main window from screenshots and screen recordings">
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={prefs.hideFromCapture}
                      onChange={(e) => {
                        setPref('hideFromCapture', e.target.checked);
                        void ipc('win-protect', e.target.checked);
                      }}
                    />
                    Hide from screen capture
                  </label>
                </Tooltip>
                <Tooltip label="Keep DawReel above other windows when capturing">
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={prefs.alwaysOnTop}
                      onChange={(e) => {
                        setPref('alwaysOnTop', e.target.checked);
                        if (!useEditorStore.getState().media) {
                          void ipc('win-top', e.target.checked);
                        }
                      }}
                    />
                    Always on top
                  </label>
                </Tooltip>
              </>
            ),
          },
          {
            value: 'defaults',
            label: 'Defaults',
            content: (
              <>
                <label className={styles.field}>
                  Handle
                  <input
                    type="text"
                    maxLength={40}
                    placeholder="Your @handle"
                    value={prefs.brand}
                    onChange={(e) => {
                      setPref('brand', e.target.value);
                      if (useEditorStore.getState().edit) {
                        useEditorStore.getState().patchEdit({ brand: e.target.value });
                        playback.scheduleSave();
                      }
                    }}
                  />
                </label>
                <div className={styles.field}>
                  <span>Handle font</span>
                  <FontPicker
                    value={prefs.brandFont}
                    weight={700}
                    className={styles.fontPicker}
                    onChange={(font) => {
                      setPref('brandFont', font);
                      if (useEditorStore.getState().edit) {
                        useEditorStore.getState().patchEdit({ brandFont: font });
                        playback.scheduleSave();
                      }
                    }}
                    onFontReady={() => playback.paint()}
                  />
                </div>
                <label className={styles.field}>
                  Opacity
                  <div className={styles.opacityRow}>
                    <input
                      type="range"
                      min={0.1}
                      max={1}
                      step={0.02}
                      value={prefs.brandOpacity}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        setPref('brandOpacity', val);
                        if (useEditorStore.getState().edit) {
                          useEditorStore.getState().patchEdit({ brandOpacity: val });
                          playback.scheduleSave();
                        }
                      }}
                    />
                    <span className={styles.opacityVal}>
                      {Math.round(prefs.brandOpacity * 100)}%
                    </span>
                  </div>
                </label>
                <div className={styles.brandPreview} aria-label="Watermark preview">
                  <span
                    style={{
                      fontFamily: `"${prefs.brandFont}", "DM Sans", sans-serif`,
                      opacity: prefs.brandOpacity,
                    }}
                  >
                    {prefs.brand.trim() || '@yourhandle'}
                  </span>
                </div>
                <label className={styles.field}>
                  Artist
                  <input
                    type="text"
                    maxLength={40}
                    placeholder="Artist name"
                    value={prefs.artist}
                    onChange={(e) => {
                      setPref('artist', e.target.value);
                      if (useEditorStore.getState().edit) {
                        useEditorStore.getState().patchEdit({ artist: e.target.value });
                        playback.scheduleSave();
                      }
                    }}
                  />
                </label>
              </>
            ),
          },
          {
            value: 'shortcuts',
            label: 'Shortcuts',
            content: (
              <dl className={styles.keysList}>
                <div>
                  <dt>Record or stop</dt>
                  <dd>{words('Ctrl+Shift+F9')}</dd>
                </div>
                <div>
                  <dt>Pause or resume</dt>
                  <dd>{words('Ctrl+Shift+F8')}</dd>
                </div>
                <div>
                  <dt>Save last 30 s</dt>
                  <dd>{words('Ctrl+Shift+F10')}</dd>
                </div>
                <div>
                  <dt>Play or pause</dt>
                  <dd>Space</dd>
                </div>
                <div>
                  <dt>Undo / Redo</dt>
                  <dd>{words('Ctrl+Z / Ctrl+Y')}</dd>
                </div>
                <div>
                  <dt>Duplicate text</dt>
                  <dd>{words('Ctrl+D')}</dd>
                </div>
                <div>
                  <dt>Trim in / out</dt>
                  <dd>I / O</dd>
                </div>
              </dl>
            ),
          },
          {
            value: 'about',
            label: 'About',
            content: (
              <>
                <div className={styles.aboutHero}>
                  <div className={styles.appBadge} aria-hidden="true">
                    <AudioWaveform size={22} strokeWidth={2.25} />
                  </div>
                  <div className={styles.heroMeta}>
                    <div className={styles.heroTop}>
                      <p className={styles.aboutTitle}>DawReel</p>
                      <span className={styles.versionPill}>v{version || '—'}</span>
                    </div>
                    <p className={styles.tagline}>Local DAW reel studio</p>
                  </div>
                </div>

                <p className={styles.aboutDesc}>
                  Record a vertical slice of your DAW with system audio and turn it into a ready-to-post reel.
                </p>

                <div className={styles.updateCard}>
                  <span className={styles.updateStatus}>
                    {updateState === 'checking' && (
                      <>
                        <RefreshCw size={15} strokeWidth={2.25} className={styles.spin} aria-hidden="true" />
                        <span>Checking…</span>
                      </>
                    )}
                    {updateState === 'up-to-date' && (
                      <>
                        <CheckCircle2 size={15} strokeWidth={2.25} className={styles.statusOk} aria-hidden="true" />
                        <strong>Up to date</strong>
                      </>
                    )}
                    {updateState === 'available' && (
                      <>
                        <ArrowUpCircle size={15} strokeWidth={2.25} className={styles.statusKey} aria-hidden="true" />
                        <strong>v{updateVersion} available</strong>
                      </>
                    )}
                    {updateState === 'error' && (
                      <>
                        <AlertCircle size={15} strokeWidth={2.25} className={styles.statusBad} aria-hidden="true" />
                        <span>Check failed</span>
                      </>
                    )}
                    {updateState === 'idle' && (
                      <>
                        <RefreshCw size={15} strokeWidth={2.25} aria-hidden="true" />
                        <span>GitHub releases</span>
                      </>
                    )}
                  </span>

                  {updateState === 'available' ? (
                    <button
                      type="button"
                      className={`accent ${styles.updateBtn}`}
                      onClick={() => void ipc('update-open')}
                    >
                      <ArrowUpCircle size={14} strokeWidth={2.25} aria-hidden="true" />
                      Download
                    </button>
                  ) : (
                    <button
                      type="button"
                      className={styles.updateBtn}
                      disabled={updateState === 'checking'}
                      onClick={() => void handleCheckUpdates()}
                    >
                      Check for updates
                    </button>
                  )}
                </div>

                <div className={styles.aboutMetaRow}>
                  <span>MIT License</span>
                  <span className={styles.dot} aria-hidden="true">·</span>
                  <span>Nothing is uploaded</span>
                  <span className={styles.dot} aria-hidden="true">·</span>
                  <span>{isMac() ? 'Mac' : 'Windows'}</span>
                </div>
              </>
            ),
          },
        ]}
      />
      <div className={`row ${styles.foot}`}>
        <span className="grow" />
        <button type="button" onClick={() => setOpen(false)}>
          <X size={16} strokeWidth={2.25} aria-hidden="true" />
          Close
        </button>
      </div>
    </Dialog>
  );
}
