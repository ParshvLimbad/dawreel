import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/fonts.css';
import './styles/tokens.css';
import './styles/base.css';
import './engine/aac';
import { App } from './App';
import { captureController } from './engine/captureController';
import { decodeAudio, freshEdit, inputFor } from './engine/editorHelpers';
import { renderReel } from './engine/exportReel';
import { trackPlayhead } from './engine/follow';
import { joinParts } from './engine/parts';
import { analyse, findKey, loudest } from './engine/sound';

if (location.search.includes('selftest')) {
  void import('./selftest').then((m) =>
    m.run({
      renderReel,
      decodeAudio,
      inputFor,
      openStream: captureController.openStream,
      closeStream: captureController.closeStream,
      freshEdit,
      trackPlayhead,
      pickSound: analyse,
      loudest,
      findKey,
      joinParts,
    }),
  );
} else {
  // The web view's own right-click menu (Reload, Save as...) only makes sense where text can be edited.
  window.addEventListener('contextmenu', (e) => {
    if (!(e.target as Element).closest?.('input:not([type="range"], [type="checkbox"]), textarea')) e.preventDefault();
  });
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
