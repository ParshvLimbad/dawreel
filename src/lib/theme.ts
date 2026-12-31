import type { AppPrefs } from './settings';

const light = window.matchMedia('(prefers-color-scheme: light)');
let wanted: AppPrefs['theme'] = 'dark';

/** Colours are in tokens.css. Canvases that use them listen for "themechange" to draw again. */
export function applyTheme(theme: AppPrefs['theme'] = wanted): void {
  wanted = theme;
  document.documentElement.dataset.theme = theme === 'system' ? (light.matches ? 'light' : 'dark') : theme;
  window.dispatchEvent(new Event('themechange'));
}
light.addEventListener('change', () => applyTheme());

export const token = (name: string): string => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
