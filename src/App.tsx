import { useEffect } from 'react';
import { CaptureView } from './components/capture/CaptureView';
import { ExportDialog } from './components/dialogs/ExportDialog';
import { MessageDialog } from './components/dialogs/MessageDialog';
import { PhoneShareDialog } from './components/dialogs/PhoneShareDialog';
import { SettingsDialog } from './components/dialogs/SettingsDialog';
import { EditorView } from './components/editor/EditorView';
import { TitleBar } from './components/layout/TitleBar';
import { TooltipProvider } from './components/ui/Tooltip';
import { captureController } from './engine/captureController';
import { findUpdate } from './engine/update';
import { ipc, ipcOn, isMac } from './lib/ipc';
import { useEditorStore } from './store/useEditorStore';
import { useUiStore } from './store/useUiStore';

export function App() {
  const view = useUiStore((s) => s.view);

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
        <MessageDialog />
      </>
    </TooltipProvider>
  );
}

import { useCaptureStore } from './store/useCaptureStore';
import type { Region } from './types/project';

function useCaptureStoreRegion(region: Region | null) {
  if (region) useCaptureStore.getState().setRegion(region);
}
