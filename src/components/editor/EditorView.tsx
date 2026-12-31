import { FolderOpen, Smartphone, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { playback } from '../../engine/playback';
import { computeJumpTargets, nextEditPoint, prevEditPoint } from '../../engine/timeline';
import { clamp, readStorage, writeStorage } from '../../lib/format';
import { ipc } from '../../lib/ipc';
import { useEditorStore } from '../../store/useEditorStore';
import { useUiStore } from '../../store/useUiStore';
import { Tooltip } from '../ui/Tooltip';
import { EditorSkeleton } from './EditorSkeleton';
import { ExtrasSection } from './ExtrasSection';
import { HandleSection } from './HandleSection';
import { LookSection } from './LookSection';
import { PictureSection } from './PictureSection';
import { PreviewPane } from './PreviewPane';
import { SoundSection } from './SoundSection';
import { TextSection } from './TextSection';
import { Timeline } from './Timeline';
import styles from './EditorView.module.css';

export function EditorView() {
  const status = useUiStore((s) => s.status);
  const statusAction = useUiStore((s) => s.statusAction);
  const setStatus = useUiStore((s) => s.setStatus);
  const openPhoneShare = useUiStore((s) => s.openPhoneShare);
  const loading = useEditorStore((s) => s.loading);
  const hasMedia = useEditorStore((s) => Boolean(s.media));
  const workspaceRef = useRef<HTMLDivElement>(null);
  const [previewWidth, setPreviewWidth] = useState<number>(() =>
    clamp(Number(readStorage('editorPreviewW', '380')) || 380, 220, 720),
  );

  const startColResize = (e: React.PointerEvent) => {
    e.preventDefault();
    const ws = workspaceRef.current;
    if (!ws) return;
    const maxW = Math.max(260, ws.getBoundingClientRect().width - 320);
    const startX = e.clientX;
    const startW = clamp(previewWidth, 220, maxW);
    let latest = startW;
    const onMove = (ev: PointerEvent) => {
      latest = Math.round(clamp(startW + (ev.clientX - startX), 220, maxW));
      setPreviewWidth(latest);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      writeStorage('editorPreviewW', String(latest));
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const st = useEditorStore.getState();
      if (!st.media || !st.edit || st.busy || st.editingTextIdx >= 0) return;
      const tag = (e.target as HTMLElement | null)?.tagName ?? '';
      if (/INPUT|SELECT|TEXTAREA/.test(tag)) return;
      const mod = e.ctrlKey || e.metaKey;

      if (mod && e.code === 'KeyZ') {
        e.preventDefault();
        if (e.shiftKey ? st.redo() : st.undo()) {
          playback.applySound();
          playback.scheduleSave();
        }
        return;
      }
      if (mod && e.code === 'KeyY') {
        e.preventDefault();
        if (st.redo()) {
          playback.applySound();
          playback.scheduleSave();
        }
        return;
      }
      if (mod && e.code === 'KeyD' && st.selectedTextIdx >= 0) {
        e.preventDefault();
        st.duplicateText(st.selectedTextIdx);
        playback.scheduleSave();
        return;
      }
      if (mod && e.code === 'KeyB') {
        e.preventDefault();
        const maxRel = Math.max(0.2, (st.media.duration - st.edit.start) / st.edit.speed);
        const tNow = st.media.video.currentTime;
        const rel = (tNow - st.edit.start) / st.edit.speed;
        if (st.selectedTextIdx >= 0 && st.edit.texts[st.selectedTextIdx]) {
          if (st.splitTextAt(st.selectedTextIdx, rel, maxRel)) {
            playback.scheduleSave();
            return;
          }
        }
        if (st.splitClipAt(tNow)) {
          playback.scheduleSave();
          return;
        }
        for (let i = st.edit.texts.length - 1; i >= 0; i--) {
          if (st.splitTextAt(i, rel, maxRel)) {
            playback.scheduleSave();
            return;
          }
        }
        return;
      }
      if (e.altKey && !mod && e.code === 'KeyX') {
        e.preventDefault();
        playback.setWindow(0, st.media.duration, true);
        return;
      }
      // Escape that closed a menu or a window has done its job.
      if (e.key === 'Escape' && !e.defaultPrevented && st.selectedTextIdx >= 0) {
        st.setSelectedText(-1);
        return;
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && st.selectedTextIdx >= 0) {
        e.preventDefault();
        st.deleteText(st.selectedTextIdx);
        playback.scheduleSave();
        return;
      }
      if (!mod && !e.altKey && !e.shiftKey && e.code === 'KeyN') {
        e.preventDefault();
        const ui = useUiStore.getState();
        ui.setPref('snapGuides', !ui.prefs.snapGuides);
        return;
      }
      if (!mod && !e.altKey && !e.shiftKey && e.code === 'KeyJ') {
        e.preventDefault();
        playback.shuttle(-1);
        return;
      }
      if (!mod && !e.altKey && !e.shiftKey && e.code === 'KeyK') {
        e.preventDefault();
        playback.shuttle(0);
        return;
      }
      if (!mod && !e.altKey && !e.shiftKey && e.code === 'KeyL') {
        e.preventDefault();
        playback.shuttle(1);
        return;
      }
      if (!mod && e.key === 'Home') {
        e.preventDefault();
        playback.seek(e.shiftKey ? 0 : st.edit.start);
        return;
      }
      if (!mod && e.key === 'End') {
        e.preventDefault();
        playback.seek(e.shiftKey ? st.media.duration : st.edit.end);
        return;
      }
      if (!mod && !e.altKey && st.selectedTextIdx >= 0 && (e.key === '[' || e.key === ']')) {
        e.preventDefault();
        const item = st.edit.texts[st.selectedTextIdx];
        if (!item) return;
        const maxRel = Math.max(0.2, (st.media.duration - st.edit.start) / st.edit.speed);
        const rel = Math.max(0, Math.round(((st.media.video.currentTime - st.edit.start) / st.edit.speed) * 100) / 100);
        if (e.key === '[' && rel < (item.to ?? maxRel) - 0.15) {
          st.updateText(st.selectedTextIdx, { from: rel }, true);
          playback.scheduleSave();
        } else if (e.key === ']' && rel > (item.from ?? 0) + 0.15) {
          st.updateText(st.selectedTextIdx, { to: Math.max((item.from ?? 0) + 0.2, rel) }, true);
          playback.scheduleSave();
        }
        return;
      }
      if (st.selectedTextIdx >= 0 && e.altKey && !mod && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        e.preventDefault();
        const item = st.edit.texts[st.selectedTextIdx];
        if (!item) return;
        const dir = e.key === 'ArrowLeft' ? -1 : 1;
        const step = st.edit.snap && st.edit.bpm ? 60 / st.edit.bpm / st.edit.speed : e.shiftKey ? 0.5 : 0.1;
        const maxRel = Math.max(0.2, (st.media.duration - st.edit.start) / st.edit.speed);
        const origFrom = item.from ?? 0;
        const origTo = item.to == null ? Math.max(origFrom + 0.2, (st.edit.end - st.edit.start) / st.edit.speed) : item.to;
        const len = Math.max(0.2, origTo - origFrom);
        const nextFrom = Math.round(clamp(origFrom + dir * step, 0, Math.max(0, maxRel - len)) * 100) / 100;
        const nextTo = Math.round((nextFrom + len) * 100) / 100;
        st.updateText(st.selectedTextIdx, { from: nextFrom, to: nextTo }, true);
        playback.scheduleSave();
        return;
      }
      if (st.selectedTextIdx < 0 && !mod && !e.altKey) {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault();
          playback.stepFrame(e.key === 'ArrowLeft' ? -1 : 1, e.shiftKey ? 10 : 1);
          return;
        }
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          const targets = computeJumpTargets(st.media.duration, st.edit, st.media.cuts);
          const cur = st.media.video.currentTime;
          playback.seek(e.key === 'ArrowUp' ? prevEditPoint(cur, targets) : nextEditPoint(cur, targets));
          return;
        }
      }
      if (st.selectedTextIdx >= 0 && !e.altKey && /^Arrow(Left|Right|Up|Down)$/.test(e.key)) {
        e.preventDefault();
        const item = st.edit.texts[st.selectedTextIdx];
        if (!item) return;
        const canvas = playback.getCanvas();
        const w = canvas?.width || 1080;
        const h = canvas?.height || 1920;
        const step = e.shiftKey ? 16 : 2;
        const nx =
          e.key === 'ArrowLeft'
            ? clamp((item.x ?? 0.5) - step / w, 0, 1)
            : e.key === 'ArrowRight'
              ? clamp((item.x ?? 0.5) + step / w, 0, 1)
              : item.x ?? 0.5;
        const ny =
          e.key === 'ArrowUp'
            ? clamp((item.y ?? 0.18) - step / h, 0, 1)
            : e.key === 'ArrowDown'
              ? clamp((item.y ?? 0.18) + step / h, 0, 1)
              : item.y ?? 0.18;
        st.updateText(st.selectedTextIdx, { x: nx, y: ny }, true);
        playback.scheduleSave();
        return;
      }
      if (/^Key[IO]$/.test(e.code) && !mod) {
        playback.setEdge(e.code === 'KeyI' ? 'start' : 'end', st.media.video.currentTime, false, true);
        return;
      }
      if (e.code === 'Space' && tag !== 'BUTTON') {
        e.preventDefault();
        playback.togglePlay();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  if (loading || !hasMedia) {
    return <EditorSkeleton />;
  }

  return (
    <main className={styles.editor} data-motion="view">
      {status && (
        <div className={styles.statusBar} data-motion="open" role="status">
          <span className="grow" style={{ overflowWrap: 'anywhere' }}>{status}</span>
          {statusAction && (
            <>
              <Tooltip label="Open in File Explorer">
                <button type="button" onClick={() => void ipc('reel-show', statusAction.showId)}>
                  <FolderOpen size={13} strokeWidth={2} aria-hidden="true" />
                  Show file
                </button>
              </Tooltip>
              <Tooltip label="Share this video over local Wi-Fi">
                <button type="button" onClick={() => openPhoneShare(statusAction.phoneId)}>
                  <Smartphone size={13} strokeWidth={2} aria-hidden="true" />
                  Send to phone
                </button>
              </Tooltip>
            </>
          )}
          <button
            type="button"
            className={styles.dismissBtn}
            aria-label="Dismiss status"
            onClick={() => setStatus('')}
          >
            <X size={13} strokeWidth={2.25} aria-hidden="true" />
          </button>
        </div>
      )}

      <div
        ref={workspaceRef}
        className={styles.workspace}
        style={{ ['--preview-w' as string]: `${previewWidth}px` }}
      >
        <PreviewPane />
        <div className={styles.splitterSlot}>
          <div
            className={styles.colSplitter}
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize preview pane"
            onPointerDown={startColResize}
          />
        </div>
        <section className={styles.controls}>
          <div className={styles.scroll}>
            <div className={styles.scrollInner} data-motion-list>
              <SoundSection />
              <PictureSection />
              <TextSection />
              <LookSection />
              <ExtrasSection />
              <HandleSection />
            </div>
          </div>
        </section>
      </div>

      <Timeline />
    </main>
  );
}
