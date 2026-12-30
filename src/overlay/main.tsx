import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../styles/fonts.css';
import '../styles/tokens.css';
import '../styles/base.css';
import { startMotion } from '../lib/motion';
import { OverlayApp } from './OverlayApp';

startMotion({ buttons: false }); // the places that take clicks must stay where they are
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <OverlayApp />
  </StrictMode>,
);
