// Custom accessible dropdowns mirroring native <select> elements.
// Opens on press-down (Rule 14), clamps to viewport, zero animation.
import { icon } from './icons.js';

const nativeVal = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
let openMenu = null;

function closeMenu(returnFocus = false) {
  if (!openMenu) return;
  const { menu, btn, onOutside, onResize } = openMenu;
  menu.remove();
  btn.setAttribute('aria-expanded', 'false');
  document.removeEventListener('pointerdown', onOutside, true);
  window.removeEventListener('resize', onResize);
  window.removeEventListener('scroll', onResize, true);
  openMenu = null;
  if (returnFocus) btn.focus();
}

export function enhanceSelect(sel) {
  if (!sel || sel.dataset.ddReady) return;
  sel.dataset.ddReady = '1';
  sel.classList.add('dd-native');

  const labelSpan = document.createElement('span');
  labelSpan.className = 'dd-label';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'dd-trigger';
  if (sel.id) btn.dataset.for = sel.id;
  btn.setAttribute('aria-haspopup', 'listbox');
  btn.setAttribute('aria-expanded', 'false');
  btn.append(labelSpan, icon('caretDown', 12));
  sel.after(btn);

  const sync = () => {
    const opt = sel.selectedOptions[0] || sel.options[0];
    labelSpan.textContent = opt ? opt.textContent : '';
    btn.disabled = sel.disabled;
    btn.hidden = sel.hidden;
    const al = sel.getAttribute('aria-label');
    if (al) btn.setAttribute('aria-label', al);
    if (sel.dataset.tip) btn.dataset.tip = sel.dataset.tip;
    else delete btn.dataset.tip;
  };

  Object.defineProperty(sel, 'value', {
    configurable: true,
    get: () => nativeVal.get.call(sel),
    set: (v) => { nativeVal.set.call(sel, v); sync(); },
  });

  const mo = new MutationObserver(sync);
  mo.observe(sel, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'hidden', 'aria-label', 'data-tip', 'selected'] });
  sel.addEventListener('change', sync);
  sync();

  const open = (openedByPointer = false) => {
    if (btn.disabled || !sel.options.length) return;
    if (openMenu?.btn === btn) { closeMenu(); return; }
    closeMenu();

    const menu = document.createElement('div');
    menu.className = 'dd-menu';
    menu.tabIndex = -1;
    menu.setAttribute('role', 'listbox');
    const al = sel.getAttribute('aria-label');
    if (al) menu.setAttribute('aria-label', al);

    const opts = [...sel.options];
    let active = Math.max(0, sel.selectedIndex);
    let dragging = openedByPointer;

    const items = opts.map((opt, idx) => {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'dd-opt';
      row.setAttribute('role', 'option');
      const selected = idx === sel.selectedIndex;
      row.setAttribute('aria-selected', String(selected));
      row.classList.toggle('on', selected);
      row.disabled = opt.disabled;
      const check = selected ? icon('check', 12) : document.createElement('span');
      if (!selected) check.className = 'dd-spacer';
      const txt = document.createElement('span');
      txt.className = 'dd-opt-text';
      txt.textContent = opt.textContent;
      row.append(check, txt);
      row.addEventListener('pointerenter', () => { if (!opt.disabled) setActive(idx); });
      row.addEventListener('pointerup', (e) => {
        if (e.button === 0 && !opt.disabled && dragging) {
          e.stopPropagation();
          choose(idx);
        }
      });
      row.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!opt.disabled) choose(idx);
      });
      return row;
    });

    const setActive = (i) => {
      active = Math.max(0, Math.min(items.length - 1, i));
      items.forEach((it, k) => it.classList.toggle('active', k === active));
      items[active]?.scrollIntoView({ block: 'nearest' });
    };

    const choose = (idx) => {
      const changed = sel.selectedIndex !== idx;
      sel.selectedIndex = idx;
      sync();
      closeMenu(true);
      if (changed) sel.dispatchEvent(new Event('change', { bubbles: true }));
    };

    menu.append(...items);
    const host = btn.closest('dialog') || document.body;
    host.append(menu);
    btn.setAttribute('aria-expanded', 'true');

    const place = () => {
      const r = btn.getBoundingClientRect();
      const pad = 8;
      menu.style.minWidth = `${Math.round(r.width)}px`;
      menu.style.maxWidth = `${Math.max(160, window.innerWidth - pad * 2)}px`;
      const m = menu.getBoundingClientRect();
      let left = Math.round(r.left);
      if (left + m.width > window.innerWidth - pad) left = Math.round(window.innerWidth - m.width - pad);
      left = Math.max(pad, left);
      let top = Math.round(r.bottom + 4);
      if (top + m.height > window.innerHeight - pad && r.top - m.height - 4 >= pad) {
        top = Math.round(r.top - m.height - 4);
      }
      menu.style.left = `${left}px`;
      menu.style.top = `${top}px`;
    };
    place();
    setActive(active);

    const onOutside = (e) => {
      if (menu.contains(e.target) || btn.contains(e.target)) return;
      closeMenu();
    };
    const onResize = () => closeMenu();
    const stopDrag = () => { dragging = false; };
    document.addEventListener('pointerup', stopDrag, { once: true });
    document.addEventListener('pointerdown', onOutside, true);
    window.addEventListener('resize', onResize);
    window.addEventListener('scroll', onResize, true);

    menu.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); setActive(active + 1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(active - 1); }
      else if (e.key === 'Home') { e.preventDefault(); setActive(0); }
      else if (e.key === 'End') { e.preventDefault(); setActive(items.length - 1); }
      else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (!opts[active]?.disabled) choose(active); }
      else if (e.key === 'Escape') { e.preventDefault(); closeMenu(true); }
    });

    if (!openedByPointer) menu.focus({ preventScroll: true });
    openMenu = { menu, btn, onOutside, onResize };
  };

  let openedByDown = false;
  btn.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || btn.disabled) return;
    e.preventDefault();
    openedByDown = true;
    open(true);
  });
  btn.addEventListener('click', (e) => {
    if (openedByDown) { openedByDown = false; return; }
    e.preventDefault();
    open(false);
  });
  btn.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); open(false); }
  });
}

export function enhanceSelects(root = document) {
  for (const sel of root.querySelectorAll('select')) enhanceSelect(sel);
}
