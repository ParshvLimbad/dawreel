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
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
