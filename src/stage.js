// Interactive on-screen preview overlay: selection bounds, 2D drag with snapping,
// width/size resize handles, inline multiline editor, floating toolbar, and safe-zone guides.
import { measureTextBox, brandBox, STYLES } from './draw.js';
import { computeSnap, safeZoneRect } from './snap.js';
import { icon } from './icons.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const svgEl = (tag, attrs = {}) => {
  const n = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  return n;
};
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export function createStage({ canvas, overlay, inlineInput, toolbar, getState, callbacks }) {
  const stage = canvas.parentElement;
  let hoverIdx = -1;
  let editingIdx = -1;
  let editOriginal = '';
  let activeDrag = null; // { mode, idx, startX, startY, origX, origY, origSize, origMaxW, box }
  let guides = [];
  let gaps = [];
  let styleMenu = null;
  let lastToolbarKey = '';

  const closeStyleMenu = () => {
    if (styleMenu) { styleMenu.remove(); styleMenu = null; document.removeEventListener('pointerdown', onStyleOutside, true); }
  };
  const onStyleOutside = (e) => {
    if (styleMenu && !styleMenu.contains(e.target)) closeStyleMenu();
  };

  function viewRect() {
    const sr = stage.getBoundingClientRect();
    const cw = canvas.width || 1080, ch = canvas.height || 1920;
    const scale = Math.min(sr.width / cw, sr.height / ch);
    const rw = cw * scale, rh = ch * scale;
    return {
      left: (sr.width - rw) / 2,
      top: (sr.height - rh) / 2,
      width: rw,
      height: rh,
      scale,
      cw, ch,
      stageLeft: sr.left,
      stageTop: sr.top,
      stageW: sr.width,
      stageH: sr.height,
    };
  }

  function toCanvas(clientX, clientY, r = viewRect()) {
    return {
      x: (clientX - r.stageLeft - r.left) / r.scale,
      y: (clientY - r.stageTop - r.top) / r.scale,
    };
  }

  function toScreen(cx, cy, r) {
    return {
      x: r.left + cx * r.scale,
      y: r.top + cy * r.scale,
    };
  }

  function visibleTexts(ed, t) {
    const rel = (t - ed.edit.start) / ed.edit.speed;
    const out = [];
    ed.edit.texts.forEach((item, i) => {
      if (rel >= item.from - 1e-3 && (item.to == null || rel < item.to)) out.push({ item, i });
    });
    return out;
  }

  function hitTest(px, py, ed, t, ctx) {
    const vis = visibleTexts(ed, t);
    for (let k = vis.length - 1; k >= 0; k--) {
      const { item, i } = vis[k];
      const m = measureTextBox(ctx, item, canvas.width, canvas.height);
      let lx = px, ly = py;
      if (m.d.rotate) {
        const rad = (-m.d.rotate * Math.PI) / 180;
        const dx = px - m.cx, dy = py - m.cy;
        lx = m.cx + dx * Math.cos(rad) - dy * Math.sin(rad);
        ly = m.cy + dx * Math.sin(rad) + dy * Math.cos(rad);
      }
      const pad = 16;
      if (lx >= m.left - pad && lx <= m.right + pad && ly >= m.top - pad && ly <= m.bottom + pad) return { idx: i, m };
    }
    return null;
  }

  function startInline(idx) {
    const st = getState();
    if (!st.ed || st.busy) return;
    const item = st.ed.edit.texts[idx];
    if (!item) return;
    closeStyleMenu();
    editingIdx = idx;
    editOriginal = item.text || '';
    callbacks.onSelect(idx);
    callbacks.onEditingChange(idx);
    inlineInput.value = item.text || '';
    inlineInput.hidden = false;
    positionInline();
    inlineInput.focus();
    inlineInput.setSelectionRange(inlineInput.value.length, inlineInput.value.length);
    toolbar.hidden = true;
    renderOverlay();
  }

  function positionInline() {
    if (editingIdx < 0) return;
    const st = getState();
    if (!st.ed) return;
    const item = st.ed.edit.texts[editingIdx];
    if (!item) return;
    const r = viewRect();
    const ctx = canvas.getContext('2d');
    const m = measureTextBox(ctx, item, r.cw, r.ch);
    const tl = toScreen(m.left, m.top, r);
    const w = Math.max(80, Math.round(m.w * r.scale));
    const h = Math.max(30, Math.round(m.h * r.scale));
    inlineInput.style.left = `${Math.round(clamp(tl.x, 4, r.stageW - w - 4))}px`;
    inlineInput.style.top = `${Math.round(clamp(tl.y, 4, r.stageH - h - 4))}px`;
    inlineInput.style.width = `${w}px`;
    inlineInput.style.minHeight = `${h}px`;
    inlineInput.style.fontFamily = `"${m.d.font}", sans-serif`;
    inlineInput.style.fontWeight = String(m.d.weight);
    inlineInput.style.fontSize = `${Math.max(12, m.d.size * r.scale)}px`;
    inlineInput.style.lineHeight = String(m.d.lineH);
    inlineInput.style.textAlign = m.d.align;
    inlineInput.style.color = m.d.style === 'Light box' && m.d.color.toLowerCase() === '#ffffff' ? '#111' : m.d.color;
    inlineInput.style.background = m.d.style === 'Light box' ? 'rgba(255,255,255,0.92)' : 'rgba(16,19,15,0.88)';
    inlineInput.style.height = 'auto';
    inlineInput.style.height = `${Math.max(h, inlineInput.scrollHeight + 2)}px`;
  }

  function finishInline(commit = true) {
    if (editingIdx < 0) return;
    const idx = editingIdx;
    const st = getState();
    const item = st.ed?.edit.texts[idx];
    if (item) {
      if (commit) {
        if (inlineInput.value !== editOriginal) {
          callbacks.onPushHistory();
          item.text = inlineInput.value;
          callbacks.onChanged();
        }
      } else {
        item.text = editOriginal;
      }
    }
    editingIdx = -1;
    inlineInput.hidden = true;
    callbacks.onEditingChange(-1);
    callbacks.onRenderControls();
    renderOverlay();
  }

  inlineInput.addEventListener('input', () => {
    const st = getState();
    const item = st.ed?.edit.texts[editingIdx];
    if (item) { item.text = inlineInput.value; positionInline(); }
  });
  inlineInput.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); finishInline(false); }
    else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); finishInline(true); }
  });
  inlineInput.addEventListener('blur', () => finishInline(true));

  function updateToolbar(box, r, item, idx) {
    if (!box || activeDrag || editingIdx >= 0) { toolbar.hidden = true; lastToolbarKey = ''; closeStyleMenu(); return; }
    toolbar.hidden = false;
    const key = `${idx}|${item.align || 'center'}|${item.style || 'Outline'}|${item.color || '#ffffff'}|${Math.round(item.size || 84)}`;
    if (key !== lastToolbarKey) {
      lastToolbarKey = key;
      const mk = (ico, tip, onclick, extraCls = '') => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `tb-btn ${extraCls}`.trim();
        b.dataset.tip = tip;
        b.setAttribute('aria-label', tip);
        b.append(icon(ico, 14));
        b.onclick = (e) => { e.stopPropagation(); onclick(b); };
        return b;
      };

      const align = item.align || 'center';
      const colorInput = document.createElement('input');
      colorInput.type = 'color';
      colorInput.className = 'tb-color';
      colorInput.value = item.color || '#ffffff';
      colorInput.dataset.tip = 'Text color';
      colorInput.setAttribute('aria-label', 'Text color');
      colorInput.onpointerdown = (e) => e.stopPropagation();
      colorInput.oninput = () => { item.color = colorInput.value; callbacks.onQuickPaint(); callbacks.onChanged(); };
      colorInput.onchange = () => { callbacks.onPushHistory(); callbacks.onRenderControls(); };

      const styleBtn = document.createElement('button');
      styleBtn.type = 'button';
      styleBtn.className = 'tb-btn tb-style';
      styleBtn.dataset.tip = 'Text style';
      styleBtn.textContent = item.style || 'Outline';
      styleBtn.onpointerdown = (e) => {
        if (e.button !== 0) return;
        e.preventDefault(); e.stopPropagation();
        if (styleMenu) { closeStyleMenu(); return; }
        const menu = document.createElement('div');
        menu.className = 'dd-menu';
        for (const s of STYLES) {
          const opt = document.createElement('button');
          opt.type = 'button';
          opt.className = `dd-opt ${s === item.style ? 'on' : ''}`;
          opt.append(...(s === item.style ? [icon('check', 12)] : []), s);
          opt.onclick = (ev) => {
            ev.stopPropagation();
            callbacks.onPushHistory();
            item.style = s;
            closeStyleMenu();
            callbacks.onChanged();
            callbacks.onRenderControls();
          };
          menu.append(opt);
        }
        const br = styleBtn.getBoundingClientRect();
        menu.style.left = `${Math.round(br.left)}px`;
        menu.style.top = `${Math.round(br.bottom + 4)}px`;
        document.body.append(menu);
        styleMenu = menu;
        document.addEventListener('pointerdown', onStyleOutside, true);
      };

      const sizeRead = document.createElement('span');
      sizeRead.className = 'tb-size num';
      sizeRead.textContent = `${Math.round(item.size || 84)}`;

      toolbar.replaceChildren(
        mk('textT', 'Edit text (double-click)', () => startInline(idx)),
        mk('alignLeft', 'Align left', () => { callbacks.onPushHistory(); item.align = 'left'; callbacks.onChanged(); callbacks.onRenderControls(); }, align === 'left' ? 'on' : ''),
        mk('alignCenter', 'Align center', () => { callbacks.onPushHistory(); item.align = 'center'; callbacks.onChanged(); callbacks.onRenderControls(); }, align === 'center' ? 'on' : ''),
        mk('alignRight', 'Align right', () => { callbacks.onPushHistory(); item.align = 'right'; callbacks.onChanged(); callbacks.onRenderControls(); }, align === 'right' ? 'on' : ''),
        styleBtn,
        colorInput,
        mk('minus', 'Smaller text', () => { callbacks.onPushHistory(); item.size = clamp((item.size || 84) - 6, 20, 240); callbacks.onChanged(); callbacks.onRenderControls(); }),
        sizeRead,
        mk('plus', 'Larger text', () => { callbacks.onPushHistory(); item.size = clamp((item.size || 84) + 6, 20, 240); callbacks.onChanged(); callbacks.onRenderControls(); }),
        mk('copy', 'Duplicate (Ctrl+D)', () => callbacks.onDuplicate(idx)),
        mk('trash', 'Delete (Del)', () => callbacks.onDelete(idx)),
      );
    }

    const tl = toScreen(box.left, box.top, r);
    const br = toScreen(box.right, box.bottom, r);
    const tr = toolbar.getBoundingClientRect();
    const tw = tr.width || 300, th = tr.height || 32;
    let left = Math.round((tl.x + br.x) / 2 - tw / 2);
    let top = Math.round(tl.y - th - 10);
    if (top < 6) top = Math.round(br.y + 10);
    left = clamp(left, 6, Math.max(6, r.stageW - tw - 6));
    top = clamp(top, 6, Math.max(6, r.stageH - th - 6));
    toolbar.style.left = `${left}px`;
    toolbar.style.top = `${top}px`;
  }

  function renderOverlay() {
    const st = getState();
    const r = viewRect();
    overlay.setAttribute('viewBox', `0 0 ${r.stageW} ${r.stageH}`);
    overlay.setAttribute('width', String(r.stageW));
    overlay.setAttribute('height', String(r.stageH));
    overlay.replaceChildren();

    if (!st.ed) { toolbar.hidden = true; return; }
    const ctx = canvas.getContext('2d');

    // Optional Reels/TikTok safe zone preview guide
    if (st.safeZone) {
      const sz = safeZoneRect(r.cw, r.ch);
      const a = toScreen(sz.left, sz.top, r), b = toScreen(sz.right, sz.bottom, r);
      overlay.append(svgEl('rect', {
        x: Math.round(a.x) + 0.5, y: Math.round(a.y) + 0.5,
        width: Math.round(b.x - a.x), height: Math.round(b.y - a.y),
        fill: 'none', stroke: '#5be0a8', 'stroke-width': 1, 'stroke-dasharray': '4 4', opacity: 0.7,
      }));
    }

    // Active snap guides (crisp 1px lines)
    for (const g of guides) {
      const color = g.kind === 'center' ? '#d4f94e' : g.kind === 'text' ? '#8c98ff' : g.kind === 'safe' ? '#5be0a8' : '#9ba394';
      const dash = g.kind === 'third' || g.kind === 'safe' ? '4 4' : '';
      if (g.axis === 'x') {
        const a = toScreen(g.pos, g.start, r), b = toScreen(g.pos, g.end, r);
        const x = Math.round(a.x) + 0.5;
        const line = svgEl('line', { x1: x, y1: Math.round(a.y), x2: x, y2: Math.round(b.y), stroke: color, 'stroke-width': 1 });
        if (dash) line.setAttribute('stroke-dasharray', dash);
        overlay.append(line);
        if (g.kind === 'text') {
          overlay.append(svgEl('line', { x1: x - 4, y1: Math.round(a.y) + 0.5, x2: x + 4, y2: Math.round(a.y) + 0.5, stroke: color, 'stroke-width': 1 }));
          overlay.append(svgEl('line', { x1: x - 4, y1: Math.round(b.y) + 0.5, x2: x + 4, y2: Math.round(b.y) + 0.5, stroke: color, 'stroke-width': 1 }));
        }
      } else {
        const a = toScreen(g.start, g.pos, r), b = toScreen(g.end, g.pos, r);
        const y = Math.round(a.y) + 0.5;
        const line = svgEl('line', { x1: Math.round(a.x), y1: y, x2: Math.round(b.x), y2: y, stroke: color, 'stroke-width': 1 });
        if (dash) line.setAttribute('stroke-dasharray', dash);
        overlay.append(line);
        if (g.kind === 'text') {
          overlay.append(svgEl('line', { x1: Math.round(a.x) + 0.5, y1: y - 4, x2: Math.round(a.x) + 0.5, y2: y + 4, stroke: color, 'stroke-width': 1 }));
          overlay.append(svgEl('line', { x1: Math.round(b.x) + 0.5, y1: y - 4, x2: Math.round(b.x) + 0.5, y2: y + 4, stroke: color, 'stroke-width': 1 }));
        }
      }
    }

    // Equal spacing gap badges
    for (const gp of gaps) {
      if (gp.axis === 'y') {
        const a = toScreen(gp.at, gp.from, r), b = toScreen(gp.at, gp.to, r);
        const x = Math.round(a.x) + 0.5, my = Math.round((a.y + b.y) / 2);
        overlay.append(svgEl('line', { x1: x, y1: Math.round(a.y), x2: x, y2: Math.round(b.y), stroke: '#8c98ff', 'stroke-width': 1 }));
        const badge = svgEl('rect', { x: x - 20, y: my - 9, width: 40, height: 18, rx: 4, fill: '#171b15', stroke: '#8c98ff', 'stroke-width': 1 });
        const lbl = svgEl('text', { x: x, y: my + 4, fill: '#edf0e6', 'font-size': 10, 'font-family': 'DM Sans, sans-serif', 'text-anchor': 'middle' });
        lbl.textContent = `${gp.px}`;
        overlay.append(badge, lbl);
      } else {
        const a = toScreen(gp.from, gp.at, r), b = toScreen(gp.to, gp.at, r);
        const y = Math.round(a.y) + 0.5, mx = Math.round((a.x + b.x) / 2);
        overlay.append(svgEl('line', { x1: Math.round(a.x), y1: y, x2: Math.round(b.x), y2: y, stroke: '#8c98ff', 'stroke-width': 1 }));
        const badge = svgEl('rect', { x: mx - 20, y: y - 9, width: 40, height: 18, rx: 4, fill: '#171b15', stroke: '#8c98ff', 'stroke-width': 1 });
        const lbl = svgEl('text', { x: mx, y: y + 4, fill: '#edf0e6', 'font-size': 10, 'font-family': 'DM Sans, sans-serif', 'text-anchor': 'middle' });
        lbl.textContent = `${gp.px}`;
        overlay.append(badge, lbl);
      }
    }

    const vis = visibleTexts(st.ed, st.t);
    const visMap = new Map(vis.map((v) => [v.i, v.item]));

    // Subtle hover box
    if (hoverIdx >= 0 && hoverIdx !== st.selected && hoverIdx !== editingIdx && visMap.has(hoverIdx)) {
      const m = measureTextBox(ctx, visMap.get(hoverIdx), r.cw, r.ch);
      const tl = toScreen(m.left, m.top, r);
      const w = Math.round(m.w * r.scale), h = Math.round(m.h * r.scale);
      const g = svgEl('g');
      if (m.d.rotate) {
        const c = toScreen(m.cx, m.cy, r);
        g.setAttribute('transform', `rotate(${m.d.rotate} ${c.x} ${c.y})`);
      }
      g.append(svgEl('rect', {
        x: Math.round(tl.x) + 0.5, y: Math.round(tl.y) + 0.5, width: w, height: h,
        fill: 'none', stroke: '#9ba394', 'stroke-width': 1, 'stroke-dasharray': '3 3',
      }));
      overlay.append(g);
    }

    // Selected text box + resize handles
    const selItem = st.selected >= 0 ? visMap.get(st.selected) : null;
    if (!selItem || editingIdx === st.selected) {
      toolbar.hidden = true;
      return;
    }

    const m = measureTextBox(ctx, selItem, r.cw, r.ch);
    const tl = toScreen(m.left, m.top, r);
    const br = toScreen(m.right, m.bottom, r);
    const x = Math.round(tl.x) + 0.5, y = Math.round(tl.y) + 0.5;
    const w = Math.max(8, Math.round(br.x - tl.x)), h = Math.max(8, Math.round(br.y - tl.y));
    const g = svgEl('g');
    if (m.d.rotate) {
      const c = toScreen(m.cx, m.cy, r);
      g.setAttribute('transform', `rotate(${m.d.rotate} ${c.x} ${c.y})`);
    }
    g.append(svgEl('rect', { x, y, width: w, height: h, fill: 'none', stroke: '#d4f94e', 'stroke-width': 1 }));

    const hs = 8;
    const handles = [
      ['nw', x - hs / 2, y - hs / 2, 'nwse-resize'],
      ['ne', x + w - hs / 2, y - hs / 2, 'nesw-resize'],
      ['sw', x - hs / 2, y + h - hs / 2, 'nesw-resize'],
      ['se', x + w - hs / 2, y + h - hs / 2, 'nwse-resize'],
    ];
    for (const [mode, hx, hy, cursor] of handles) {
      const hr = svgEl('rect', {
        x: Math.round(hx) + 0.5, y: Math.round(hy) + 0.5, width: hs, height: hs,
        rx: 2, fill: '#d4f94e', stroke: '#14180a', 'stroke-width': 1,
        class: 'stage-handle', 'data-mode': mode, style: `cursor:${cursor}`,
      });
      g.append(hr);
    }

    // Side width bars (reflow wrap maxW)
    const barH = Math.min(20, Math.max(8, h * 0.45));
    for (const [mode, bx] of [['w', x - 3], ['e', x + w - 3]]) {
      const brEl = svgEl('rect', {
        x: Math.round(bx) + 0.5, y: Math.round(y + h / 2 - barH / 2) + 0.5, width: 6, height: Math.round(barH),
        rx: 2, fill: '#d4f94e', stroke: '#14180a', 'stroke-width': 1,
        class: 'stage-handle', 'data-mode': mode, style: 'cursor:ew-resize',
      });
      g.append(brEl);
    }

    overlay.append(g);
    updateToolbar(m, r, selItem, st.selected);
  }

  function onPointerDown(e) {
    if (e.button !== 0 || editingIdx >= 0) return;
    const st = getState();
    if (!st.ed || st.busy) return;
    closeStyleMenu();

    const handle = e.target.closest?.('.stage-handle');
    const r = viewRect();
    const p = toCanvas(e.clientX, e.clientY, r);
    const ctx = canvas.getContext('2d');

    if (handle && st.selected >= 0) {
      const item = st.ed.edit.texts[st.selected];
      if (!item) return;
      e.preventDefault(); e.stopPropagation();
      const m = measureTextBox(ctx, item, r.cw, r.ch);
      callbacks.onDragStart();
      activeDrag = {
        mode: handle.dataset.mode,
        idx: st.selected,
        startClientX: e.clientX, startClientY: e.clientY,
        startX: p.x, startY: p.y,
        origX: m.d.x, origY: m.d.y,
        origSize: m.d.size, origMaxW: m.d.maxW,
        origBox: m,
      };
      stage.setPointerCapture(e.pointerId);
      toolbar.hidden = true;
      return;
    }

    if (e.target !== canvas) return;
    const hit = hitTest(p.x, p.y, st.ed, st.t, ctx);
    if (hit) {
      e.preventDefault();
      callbacks.onSelect(hit.idx);
      callbacks.onDragStart();
      activeDrag = {
        mode: 'move',
        idx: hit.idx,
        startClientX: e.clientX, startClientY: e.clientY,
        startX: p.x, startY: p.y,
        origX: hit.m.d.x, origY: hit.m.d.y,
        origSize: hit.m.d.size, origMaxW: hit.m.d.maxW,
        origBox: hit.m,
        moved: false,
      };
      stage.setPointerCapture(e.pointerId);
      toolbar.hidden = true;
      renderOverlay();
    } else {
      if (st.selected >= 0) { callbacks.onSelect(-1); renderOverlay(); }
      else callbacks.onTogglePlay();
    }
  }

  function onPointerMove(e) {
    const st = getState();
    if (!st.ed) return;
    const r = viewRect();
    const p = toCanvas(e.clientX, e.clientY, r);
    const ctx = canvas.getContext('2d');

    if (!activeDrag) {
      const hit = e.target === canvas ? hitTest(p.x, p.y, st.ed, st.t, ctx) : null;
      const next = hit ? hit.idx : -1;
      if (next !== hoverIdx) {
        hoverIdx = next;
        canvas.style.cursor = next >= 0 ? 'grab' : '';
        renderOverlay();
      }
      return;
    }

    const item = st.ed.edit.texts[activeDrag.idx];
    if (!item) return;
    const dxPx = p.x - activeDrag.startX;
    const dyPx = p.y - activeDrag.startY;
    if (Math.hypot(e.clientX - activeDrag.startClientX, e.clientY - activeDrag.startClientY) > 2) activeDrag.moved = true;

    if (activeDrag.mode === 'move') {
      let lx = dxPx, ly = dyPx;
      if (e.shiftKey) { if (Math.abs(lx) >= Math.abs(ly)) ly = 0; else lx = 0; }
      item.x = clamp(activeDrag.origX + lx / r.cw, 0, 1);
      item.y = clamp(activeDrag.origY + ly / r.ch, 0, 1);
      const box = measureTextBox(ctx, item, r.cw, r.ch);
      const others = visibleTexts(st.ed, st.t)
        .filter((v) => v.i !== activeDrag.idx)
        .map((v) => measureTextBox(ctx, v.item, r.cw, r.ch));
      const snap = computeSnap({
        box,
        canvasW: r.cw, canvasH: r.ch,
        others,
        thresholdPx: 7 / r.scale,
        safeZone: safeZoneRect(r.cw, r.ch),
        brandRect: brandBox(ctx, st.ed.edit.brand, r.cw, r.ch),
        bypass: !st.snapOn || e.altKey,
      });
      if (snap.dx) item.x = clamp(item.x + snap.dx / r.cw, 0, 1);
      if (snap.dy) item.y = clamp(item.y + snap.dy / r.ch, 0, 1);
      guides = snap.guides;
      gaps = snap.gaps;
    } else if (activeDrag.mode === 'e' || activeDrag.mode === 'w') {
      const sign = activeDrag.mode === 'e' ? 1 : -1;
      const deltaW = (sign * dxPx * (item.align === 'center' || !item.align ? 2 : 1)) / r.cw;
      item.maxW = clamp(activeDrag.origMaxW + deltaW, 0.2, 0.96);
      guides = []; gaps = [];
    } else {
      const dist0 = Math.max(20, Math.hypot(activeDrag.startX - activeDrag.origBox.cx, activeDrag.startY - activeDrag.origBox.cy));
      const dist1 = Math.max(20, Math.hypot(p.x - activeDrag.origBox.cx, p.y - activeDrag.origBox.cy));
      item.size = Math.round(clamp(activeDrag.origSize * (dist1 / dist0), 20, 240));
      guides = []; gaps = [];
    }

    canvas.style.cursor = activeDrag.mode === 'move' ? 'grabbing' : '';
    callbacks.onDragFrame();
    renderOverlay();
  }

  function onPointerUp(e) {
    if (!activeDrag) return;
    const moved = activeDrag.moved || activeDrag.mode !== 'move';
    activeDrag = null;
    guides = []; gaps = [];
    canvas.style.cursor = hoverIdx >= 0 ? 'grab' : '';
    if (stage.hasPointerCapture(e.pointerId)) stage.releasePointerCapture(e.pointerId);
    callbacks.onDragEnd(moved);
    renderOverlay();
  }

  function onDoubleClick(e) {
    if (e.target !== canvas) return;
    const st = getState();
    if (!st.ed || st.busy) return;
    const r = viewRect();
    const p = toCanvas(e.clientX, e.clientY, r);
    const hit = hitTest(p.x, p.y, st.ed, st.t, canvas.getContext('2d'));
    if (hit) { e.preventDefault(); startInline(hit.idx); }
  }

  stage.addEventListener('pointerdown', onPointerDown);
  stage.addEventListener('pointermove', onPointerMove);
  stage.addEventListener('pointerup', onPointerUp);
  stage.addEventListener('pointercancel', onPointerUp);
  stage.addEventListener('dblclick', onDoubleClick);

  const ro = new ResizeObserver(() => {
    renderOverlay();
    if (editingIdx >= 0) positionInline();
  });
  ro.observe(stage);

  return {
    sync: renderOverlay,
    startInline,
    finishInline,
    isEditing: () => editingIdx >= 0,
    isDragging: () => !!activeDrag,
    reset() { hoverIdx = -1; editingIdx = -1; activeDrag = null; guides = []; gaps = []; inlineInput.hidden = true; toolbar.hidden = true; closeStyleMenu(); renderOverlay(); },
  };
}
