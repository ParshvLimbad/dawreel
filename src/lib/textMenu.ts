// The right-click menu of text fields, in the app's own look. Plain DOM and not React, so that an open
// dialog or popover does not take a click in it for a click outside.
const TEXT = 'textarea, input:not([type="range"], [type="checkbox"])';

let close: (() => void) | null = null;

function open(field: HTMLInputElement | HTMLTextAreaElement, x: number, y: number) {
  close?.();
  const menu = document.createElement('div');
  menu.className = 'text-menu';
  menu.dataset.motion = 'pop';
  menu.setAttribute('role', 'menu');
  // Number fields do not tell what is selected, so ask the document.
  const some = Boolean(String(document.getSelection())) || field.selectionStart !== field.selectionEnd;
  const fixed = field.readOnly || field.disabled;
  const items: Array<[string, boolean, () => unknown]> = [
    ['Cut', some && !fixed, () => document.execCommand('cut')],
    ['Copy', some, () => document.execCommand('copy')],
    [
      'Paste',
      !fixed,
      async () => {
        const text = await navigator.clipboard.readText().catch(() => '');
        field.focus();
        if (text) document.execCommand('insertText', false, text);
      },
    ],
    ['Select all', Boolean(field.value), () => field.select()],
  ];
  for (const [label, on, run] of items) {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('role', 'menuitem');
    b.textContent = label;
    b.disabled = !on;
    b.addEventListener('click', () => {
      close?.();
      void run();
    });
    menu.append(b);
  }
  // Keeps the field focused and its text selected.
  for (const type of ['pointerdown', 'mousedown', 'click', 'contextmenu']) {
    menu.addEventListener(type, (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
  }
  document.body.append(menu);
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(4, Math.min(x, innerWidth - r.width - 4))}px`;
  menu.style.top = `${Math.max(4, Math.min(y, innerHeight - r.height - 4))}px`;

  const outside = (e: Event) => {
    if (!menu.contains(e.target as Node)) close?.();
  };
  const key = (e: KeyboardEvent) => {
    close?.();
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopImmediatePropagation(); // only the menu goes away, not the dialog behind it
  };
  const gone = () => close?.();
  window.addEventListener('pointerdown', outside, true);
  window.addEventListener('wheel', gone, true);
  window.addEventListener('blur', gone);
  window.addEventListener('keydown', key, true);
  close = () => {
    close = null;
    menu.remove();
    window.removeEventListener('pointerdown', outside, true);
    window.removeEventListener('wheel', gone, true);
    window.removeEventListener('blur', gone);
    window.removeEventListener('keydown', key, true);
  };
}

/** On a Mac text fields keep the system's menu; everywhere else on the page there is none. */
export function setUpContextMenu(keepSystemMenu: boolean): void {
  window.addEventListener('contextmenu', (e) => {
    const field = (e.target as Element).closest?.<HTMLInputElement | HTMLTextAreaElement>(TEXT);
    if (field && keepSystemMenu) return;
    e.preventDefault();
    if (field) open(field, e.clientX, e.clientY);
  });
}
