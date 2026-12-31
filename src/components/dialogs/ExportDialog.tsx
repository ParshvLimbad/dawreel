import { Check, CheckCircle2, FolderOpen, RotateCcw, Smartphone, Upload, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { FORMATS } from '../../engine/draw';
import { outLength } from '../../engine/editorHelpers';
import {
  DEFAULT_EXPORT_OPTIONS,
  estimateExportBytes,
  exportDimensions,
  type ExportAudioBitrate,
  type ExportOptions,
  type ExportQuality,
  type ExportResolution,
} from '../../engine/exportReel';
import { playback } from '../../engine/playback';
import { fine, readStorage, writeStorage } from '../../lib/format';
import { glide } from '../../lib/motion';
import { ipc, isMac } from '../../lib/ipc';
import { useEditorStore } from '../../store/useEditorStore';
import { useUiStore } from '../../store/useUiStore';
import { FolderDialog } from './FolderDialog';
import { Dialog } from '../ui/Dialog';
import { Select } from '../ui/Select';
import { Tooltip } from '../ui/Tooltip';
import styles from './ExportDialog.module.css';

const STORAGE_KEY = 'exportOptions';

function loadOptions(): ExportOptions {
  try {
    const raw = readStorage(STORAGE_KEY, '');
    if (!raw) return DEFAULT_EXPORT_OPTIONS;
    const parsed = JSON.parse(raw) as Partial<ExportOptions>;
    return { ...DEFAULT_EXPORT_OPTIONS, ...parsed };
  } catch {
    return DEFAULT_EXPORT_OPTIONS;
  }
}

function saveOptions(opts: ExportOptions) {
  writeStorage(STORAGE_KEY, JSON.stringify(opts));
}

function formatBytes(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  if (mb >= 100) return `~${Math.round(mb)} MB`;
  return `~${mb.toFixed(1)} MB`;
}

function formatEta(sec: number | null): string {
  if (sec === null) return 'Calculating time left…';
  if (sec <= 1) return 'Almost done…';
  if (sec < 60) return `~${sec} s remaining`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `~${m}m ${String(s).padStart(2, '0')}s remaining`;
}

export function ExportDialog() {
  const open = useUiStore((s) => s.exportOpen);
  const setExportOpen = useUiStore((s) => s.setExportOpen);
  const openPhoneShare = useUiStore((s) => s.openPhoneShare);

  const edit = useEditorStore((s) => s.edit);
  const currentTime = useEditorStore((s) => s.currentTime);
  const exportPct = useEditorStore((s) => s.exportPct);
  const exportEtaSec = useEditorStore((s) => s.exportEtaSec);
  const exportResult = useEditorStore((s) => s.exportResult);
  const exportError = useEditorStore((s) => s.exportError);

  const previewRef = useRef<HTMLCanvasElement>(null);
  const [options, setOptions] = useState<ExportOptions>(loadOptions);
  const [defaultDir, setDefaultDir] = useState('Videos\\DawReel');

  const isExporting = exportPct !== null;

  useEffect(() => {
    if (!open) return;
    void ipc('default-export-dir').then((d) => {
      if (d) setDefaultDir(d);
    });
  }, [open]);

  const [browsing, setBrowsing] = useState(false);
  const effectiveDir = options.saveDir || defaultDir;

  const handleBrowseFolder = async () => {
    if (!isMac()) {
      setBrowsing(true);
      return;
    }
    const picked = await ipc('pick-folder', effectiveDir);
    if (picked) patchOption('saveDir', picked);
  };

  const patchOption = <K extends keyof ExportOptions>(key: K, value: ExportOptions[K]) => {
    setOptions((prev) => {
      const next = { ...prev, [key]: value };
      saveOptions(next);
      return next;
    });
  };

  // Paint the live frame snapshot into the export dialog preview canvas.
  useEffect(() => {
    if (!open || !edit) return;
    const draw = () => {
      const dst = previewRef.current;
      const src = playback.getCanvas();
      if (!dst || !src) return;
      const [fw, fh] = FORMATS[edit.format];
      if (dst.width !== fw || dst.height !== fh) {
        dst.width = fw;
        dst.height = fh;
      }
      const ctx = dst.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(src, 0, 0, fw, fh);
    };
    const id = requestAnimationFrame(draw);
    const unsub = playback.subscribePaint(draw);
    return () => {
      cancelAnimationFrame(id);
      unsub();
    };
  }, [open, edit, currentTime]);

  if (!edit) return null;

  const [fullW, fullH] = FORMATS[edit.format];
  const [lowW, lowH] = exportDimensions(edit.format, '720p');
  const [outW, outH] = exportDimensions(edit.format, options.resolution);
  const lengthSec = outLength(edit);
  const estBytes = estimateExportBytes(lengthSec, options);

  const handleClose = () => {
    setExportOpen(false);
  };

  const handleStartExport = () => {
    void playback.exportReel(options);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) handleClose();
      }}
      title="Export reel"
      className={styles.dialog}
    >
      <button
        type="button"
        className={styles.closeIcon}
        aria-label="Close export dialog"
        onClick={handleClose}
      >
        <X size={15} strokeWidth={2.25} aria-hidden="true" />
      </button>

      <div className={styles.layout}>
        <div className={styles.previewCol}>
          <div className={styles.previewFrame}>
            <canvas
              ref={previewRef}
              className={styles.previewCanvas}
              width={fullW}
              height={fullH}
              aria-label="Export preview"
            />
          </div>
          <div className={styles.metaRow}>
            <span className={styles.metaPill}>{outW}×{outH}</span>
            <span className={styles.metaPill}>{fine(lengthSec)}</span>
            <span className={styles.metaPill}>{formatBytes(estBytes)}</span>
            <span className={styles.metaPill}>H.264 · AAC</span>
          </div>
        </div>

        <div className={styles.optionsCol}>
          <div className={styles.fields}>
            <div className={styles.field}>
              <span>Frame rate</span>
              <Select
                compact
                ariaLabel="Frame rate"
                disabled={isExporting}
                value={String(edit.fps)}
                onValueChange={(v) => {
                  useEditorStore.getState().patchEdit({ fps: Number(v) === 30 ? 30 : 60 });
                  playback.scheduleSave();
                }}
                options={[
                  { value: '60', label: '60 fps (smooth)' },
                  { value: '30', label: '30 fps (smaller)' },
                ]}
              />
            </div>

            <div className={styles.field}>
              <span>Resolution</span>
              <Select
                compact
                ariaLabel="Resolution"
                disabled={isExporting}
                value={options.resolution}
                onValueChange={(v) => patchOption('resolution', v as ExportResolution)}
                options={[
                  { value: 'full', label: `Full (${fullW}×${fullH})` },
                  { value: '720p', label: `720p (${lowW}×${lowH})` },
                ]}
              />
            </div>

            <div className={styles.field}>
              <span>Quality</span>
              <Select
                compact
                ariaLabel="Video quality"
                disabled={isExporting}
                value={options.quality}
                onValueChange={(v) => patchOption('quality', v as ExportQuality)}
                options={[
                  { value: 'high', label: 'High (18 Mbps)' },
                  { value: 'standard', label: 'Standard (12 Mbps)' },
                  { value: 'compact', label: 'Compact (6 Mbps)' },
                ]}
              />
            </div>

            <div className={styles.field}>
              <span>Audio</span>
              <Select
                compact
                ariaLabel="Audio bitrate"
                disabled={isExporting}
                value={String(options.audioBitrate)}
                onValueChange={(v) => patchOption('audioBitrate', Number(v) as ExportAudioBitrate)}
                options={[
                  { value: '320000', label: '320 kbps AAC' },
                  { value: '192000', label: '192 kbps AAC' },
                  { value: '128000', label: '128 kbps AAC' },
                ]}
              />
            </div>

            <div className={styles.field}>
              <span>Save to</span>
              <div className={styles.dirRow}>
                <Tooltip label={effectiveDir}>
                  <span className={styles.dirPath}>
                    <bdi>{effectiveDir}</bdi>
                  </span>
                </Tooltip>
                <button
                  type="button"
                  className={styles.dirBtn}
                  disabled={isExporting}
                  onClick={() => void handleBrowseFolder()}
                >
                  <FolderOpen size={13} strokeWidth={2} aria-hidden="true" />
                  Browse
                </button>
                {options.saveDir && (
                  <Tooltip label="Reset to default folder">
                    <button
                      type="button"
                      className={styles.dirReset}
                      aria-label="Reset to default folder"
                      disabled={isExporting}
                      onClick={() => patchOption('saveDir', '')}
                    >
                      <RotateCcw size={12} strokeWidth={2.25} aria-hidden="true" />
                    </button>
                  </Tooltip>
                )}
              </div>
            </div>
          </div>

          <div className={styles.checks}>
            <label className="check">
              <input
                type="checkbox"
                disabled={isExporting}
                checked={options.fastStart}
                onChange={(e) => patchOption('fastStart', e.target.checked)}
              />
              <span>Optimize for streaming (fast start)</span>
            </label>
            <label className="check">
              <input
                type="checkbox"
                disabled={isExporting}
                checked={options.saveCoverToo}
                onChange={(e) => patchOption('saveCoverToo', e.target.checked)}
              />
              <span>Also save cover PNG</span>
            </label>
          </div>

          <div className={styles.actionArea}>
            {isExporting ? (
              <div className={styles.progressBox} data-motion="grow" role="status" aria-live="polite">
                <div className={styles.progressTop}>
                  <span className={styles.bigPct}>{exportPct}%</span>
                  <span className={styles.etaText}>{formatEta(exportEtaSec)}</span>
                </div>
                <div className={styles.track}>
                  <div ref={(el) => glide(el, { width: `${Math.max(2, exportPct)}%` })} className={styles.fill} />
                </div>
                <button
                  type="button"
                  className={styles.cancelBtn}
                  onClick={() => playback.cancelExport()}
                >
                  Cancel export
                </button>
              </div>
            ) : exportResult ? (
              <div className={styles.doneBox} data-motion="grow" role="status">
                <div className={styles.doneHead}>
                  <CheckCircle2 size={18} strokeWidth={2.25} className={styles.doneIcon} aria-hidden="true" />
                  <span>Reel saved</span>
                </div>
                <p className={styles.donePath}>{exportResult.file}</p>
                <div className={styles.doneActions}>
                  <button
                    type="button"
                    onClick={() => void ipc('reel-show', exportResult.id)}
                  >
                    <FolderOpen size={14} strokeWidth={2} aria-hidden="true" />
                    Show file
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setExportOpen(false);
                      openPhoneShare(exportResult.id);
                    }}
                  >
                    <Smartphone size={14} strokeWidth={2} aria-hidden="true" />
                    Send to phone
                  </button>
                  <button type="button" className="accent" onClick={handleClose}>
                    <Check size={14} strokeWidth={2.5} aria-hidden="true" />
                    Done
                  </button>
                </div>
              </div>
            ) : (
              <>
                {exportError && (
                  <p className={styles.errorText} role="alert">
                    {exportError}
                  </p>
                )}
                <button type="button" className="big" onClick={handleStartExport}>
                  <Upload size={16} strokeWidth={2.25} aria-hidden="true" />
                  {exportError ? 'Try again' : 'Export reel'}
                </button>
                <p className={`hint ${styles.destHint}`}>
                  Saves locally as MP4
                </p>
              </>
            )}
          </div>
        </div>
      </div>
      {browsing && (
        <FolderDialog
          from={effectiveDir}
          onClose={() => setBrowsing(false)}
          onPick={(path) => {
            patchOption('saveDir', path);
            setBrowsing(false);
          }}
        />
      )}
    </Dialog>
  );
}
