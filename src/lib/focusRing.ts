/**
 * The outline that shows where the keyboard is, only for whoever uses the Tab key. The browser also draws it
 * after a click, for example on the button of a dropdown that has just closed, and leaves it there.
 */
export function setUpFocusRing(): void {
  const root = document.documentElement;
  window.addEventListener('keydown', (e) => e.key === 'Tab' && root.toggleAttribute('data-tabbing', true), true);
  window.addEventListener('pointerdown', () => root.removeAttribute('data-tabbing'), true);
}
