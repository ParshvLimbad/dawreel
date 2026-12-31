import {
  ClipboardPaste,
  Copy,
  Pause,
  Play,
  Plus,
  Redo2,
  RefreshCw,
  Scissors,
  Settings,
  TextSelect,
  Undo2,
  Upload,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { CaptureView } from './components/capture/CaptureView';
import { AlertDialog } from './components/dialogs/AlertDialog';
import { ExportDialog } from './components/dialogs/ExportDialog';
import { MessageDialog } from './components/dialogs/MessageDialog';
import { PhoneShareDialog } from './components/dialogs/PhoneShareDialog';
import { SettingsDialog } from './components/dialogs/SettingsDialog';
import { EditorView } from './components/editor/EditorView';
import { TimelineMenu, type TimelineMenuEntry } from './components/editor/TimelineMenu';
import { TitleBar } from './components/layout/TitleBar';
import { TooltipProvider } from './components/ui/Tooltip';
import { captureController } from './engine/captureController';
import { playback } from './engine/playback';
import { findUpdate } from './engine/update';
import { ipc, ipcOn, isMac } from './lib/ipc';
import { useEditorStore } from './store/useEditorStore';
import { useUiStore } from './store/useUiStore';

export function App() {
  const view = useUiStore((s) => s.view);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; items: TimelineMenuEntry[] } | null>(null);

  useEffect(() => {
    const onContextMenu = (e: MouseEvent) => {
      // Allow component-specific menus (like Timeline clip/text menus) that handle the event.
      if (e.defaultPrevented) return;
      e.preventDefault();

      const target = e.target as HTMLElement | null;
      const editable = target?.closest('input, textarea, [contenteditable="true"]') as
        | HTMLInputElement
        | HTMLTextAreaElement
        | null;

      if (editable) {
        const isInput = editable instanceof HTMLInputElement || editable instanceof HTMLTextAreaElement;
        const hasSel = isInput
          ? (editable.selectionStart ?? 0) !== (editable.selectionEnd ?? 0)
          : Boolean(window.getSelection()?.toString());
        const readOnly = isInput && (editable.readOnly || editable.disabled);
        const items: TimelineMenuEntry[] = [
          {
            label: 'Cut',
            icon: <Scissors size={12} strokeWidth={2} />,
            shortcut: 'Ctrl+X',
            disabled: readOnly || !hasSel,
            onSelect: () => {
              editable.focus();
              document.execCommand('cut');
            },
          },
          {
            label: 'Copy',
            icon: <Copy size={12} strokeWidth={2} />,
            shortcut: 'Ctrl+C',
            disabled: !hasSel,
            onSelect: () => {
              editable.focus();
              document.execCommand('copy');
            },
          },
          {
            label: 'Paste',
            icon: <ClipboardPaste size={12} strokeWidth={2} />,
            shortcut: 'Ctrl+V',
            disabled: readOnly,
            onSelect: () => {
              editable.focus();
              void navigator.clipboard.readText().then((txt) => {
                if (!txt || !isInput) {
                  document.execCommand('paste');
                  return;
                }
                const start = editable.selectionStart ?? editable.value.length;
                const end = editable.selectionEnd ?? editable.value.length;
                const setter = Object.getOwnPropertyDescriptor(
                  editable instanceof HTMLTextAreaElement
                    ? HTMLTextAreaElement.prototype
                    : HTMLInputElement.prototype,
                  'value',
                )?.set;
                const next = editable.value.slice(0, start) + txt + editable.value.slice(end);
                setter?.call(editable, next);
                editable.setSelectionRange(start + txt.length, start + txt.length);
                editable.dispatchEvent(new Event('input', { bubbles: true }));
              });
            },
          },
          { type: 'sep' },
          {
            label: 'Select all',
            icon: <TextSelect size={12} strokeWidth={2} />,
            shortcut: 'Ctrl+A',
            onSelect: () => {
              editable.focus();
              if (isInput) editable.select();
              else document.execCommand('selectAll');
            },
          },
        ];
        setCtxMenu({ x: e.clientX, y: e.clientY, items });
        return;
      }

      const selectedText = window.getSelection()?.toString() ?? '';
      if (selectedText) {
        setCtxMenu({
          x: e.clientX,
          y: e.clientY,
          items: [
            {
              label: 'Copy',
              icon: <Copy size={12} strokeWidth={2} />,
              shortcut: 'Ctrl+C',
              onSelect: () => void navigator.clipboard.writeText(selectedText),
            },
          ],
        });
        return;
      }

      const ui = useUiStore.getState();
      const ed = useEditorStore.getState();
      if (ui.view === 'editor' && ed.media && ed.edit) {
        const items: TimelineMenuEntry[] = [
          {
            label: ed.playing ? 'Pause' : 'Play',
            icon: ed.playing ? <Pause size={12} strokeWidth={2} /> : <Play size={12} strokeWidth={2} />,
            shortcut: 'Space',
            disabled: ed.busy,
            onSelect: () => playback.togglePlay(),
          },
          { type: 'sep' },
          {
            label: 'Undo',
            icon: <Undo2 size={12} strokeWidth={2} />,
            shortcut: 'Ctrl+Z',
            disabled: ed.busy || ed.history.length === 0,
            onSelect: () => {
              if (useEditorStore.getState().undo()) {
                playback.applySound();
                playback.scheduleSave();
              }
            },
          },
          {
            label: 'Redo',
            icon: <Redo2 size={12} strokeWidth={2} />,
            shortcut: 'Ctrl+Y',
            disabled: ed.busy || ed.redoStack.length === 0,
            onSelect: () => {
              if (useEditorStore.getState().redo()) {
                playback.applySound();
                playback.scheduleSave();
              }
            },
          },
          { type: 'sep' },
          {
            label: 'Add text',
            icon: <Plus size={12} strokeWidth={2.25} />,
            disabled: ed.busy,
            onSelect: () => {
              const rel = Math.max(0, (ed.currentTime - ed.edit!.start) / ed.edit!.speed);
              const idx = useEditorStore.getState().addText('', rel);
              playback.scheduleSave();
              if (idx >= 0) useEditorStore.getState().setEditingText(idx);
            },
          },
          {
            label: 'Export reel',
            icon: <Upload size={12} strokeWidth={2} />,
            onSelect: () => {
              useEditorStore.getState().setExportResult(null);
              useEditorStore.getState().setExportError('');
              ui.setExportOpen(true);
            },
          },
          { type: 'sep' },
          {
            label: 'Settings',
            icon: <Settings size={12} strokeWidth={2} />,
            onSelect: () => ui.setSettingsOpen(true),
          },
        ];
        setCtxMenu({ x: e.clientX, y: e.clientY, items });
        return;
      }

      setCtxMenu({
        x: e.clientX,
        y: e.clientY,
        items: [
          {
            label: 'Refresh recordings',
            icon: <RefreshCw size={12} strokeWidth={2} />,
            onSelect: () => void captureController.refreshReels(),
          },
          { type: 'sep' },
          {
            label: 'Settings',
            icon: <Settings size={12} strokeWidth={2} />,
            onSelect: () => ui.setSettingsOpen(true),
          },
        ],
      });
    };

    window.addEventListener('contextmenu', onContextMenu);
    return () => window.removeEventListener('contextmenu', onContextMenu);
  }, []);

  useEffect(() => {
    window.__startCapture = captureController.openStream;

    const unPress = ipcOn('press', (key) => {
      const editor = useEditorStore.getState();
      if (editor.media || editor.loading) return;
      if (key === 'record') void captureController.toggleRecord();
      else if (key === 'pause') void captureController.togglePause();
      else if (key === 'undo') captureController.undoPart();
      else if (key === 'replay') void captureController.saveReplay();
    });

    const unRegion = ipcOn('region', (r) => captureController.onRegionChange(r));

    const init = async () => {
      const region = await ipc('region-get');
      useCaptureStoreRegion(region);
      await Promise.all([
        captureController.refreshReels(),
        captureController.refreshDisplays(),
        captureController.refreshMicrophones(),
      ]);
      const prefs = useUiStore.getState().prefs;
      void ipc('overlay-show', !prefs.full && prefs.showFrame);
      captureController.syncOverlay();
      const ver = await ipc('app-version');
      useUiStore.getState().setVersion(ver);
      if (!prefs.hideFromCapture) await ipc('win-protect', false);
      if (!prefs.alwaysOnTop) await ipc('win-top', false);
      void findUpdate(ver, isMac()).then((v) => {
        if (v) useUiStore.getState().setUpdateVersion(v);
      });
      await ipc('start-capture');
    };

    void init();

    return () => {
      unPress();
      unRegion();
    };
  }, []);

  return (
    <TooltipProvider>
      <>
        <TitleBar />
        {view === 'capture' ? <CaptureView /> : <EditorView />}
        <ExportDialog />
        <SettingsDialog />
        <PhoneShareDialog />
        <AlertDialog />
        <MessageDialog />
        {ctxMenu && (
          <TimelineMenu
            x={ctxMenu.x}
            y={ctxMenu.y}
            items={ctxMenu.items}
            onClose={() => setCtxMenu(null)}
          />
        )}
      </>
    </TooltipProvider>
  );
}

import { useCaptureStore } from './store/useCaptureStore';
import type { Region } from './types/project';

function useCaptureStoreRegion(region: Region | null) {
  if (region) useCaptureStore.getState().setRegion(region);
}
