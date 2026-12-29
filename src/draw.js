// One drawing routine for both the preview and the export, so what you see is what you get.
import { kickAt } from './sound.js';
import { lineAt } from './follow.js';
import { bands, visualizer, BARS } from './visuals.js';

export const FORMATS = { '9:16': [1080, 1920], '4:5': [1080, 1350], '1:1': [1080, 1080], '16:9': [1920, 1080] };
export const LOOKS = ['None', 'Film', 'Mono', 'VHS', 'CRT', 'Leak', 'Dream', 'Neon', 'Pixel', 'Glitch'];
export const STYLES = ['Outline', 'Plain', 'Dark box', 'Light box'];
export const MOVES = ['None', 'Pop', 'Fade', 'Slide', 'Type'];
export const FONTS = ['DM Sans', 'Segoe UI', 'Impact', 'Georgia', 'Consolas'];
export const WEIGHTS = [[400, 'Regular'], [600, 'Medium'], [700, 'Bold'], [800, 'Extra bold']];
let W = 1080, H = 1920; // set per frame from the target canvas

const make = (w, h) => new OffscreenCanvas(w, h);
const tmp = make(W, H), tctx = tmp.getContext('2d');
const small = make(W / 6, H / 6), sctx = small.getContext('2d');
const chan = make(W, H).getContext('2d');
function resize(w, h) {
  W = w; H = h;
  for (const [c, k] of [[tmp, 1], [chan.canvas, 1], [small, 6]]) if (c.width !== w / k || c.height !== h / k) { c.width = w / k; c.height = h / k; }
}

// Seeded noise tiles keep the grain identical between preview and export.
const tiles = [];
function rand(seed) { let s = seed; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
for (let n = 0; n < 6; n++) {
  const r = rand(n + 7), c = make(256, 256), x = c.getContext('2d'), img = x.createImageData(256, 256);
  for (let i = 0; i < img.data.length; i += 4) { img.data[i] = img.data[i + 1] = img.data[i + 2] = r() * 255; img.data[i + 3] = 255; }
  x.putImageData(img, 0, 0);
  tiles.push(c);
}
const lines = make(4, 6);
{ const x = lines.getContext('2d'); x.fillStyle = '#000'; x.fillRect(0, 3, 4, 3); }

function noise(ctx, t, alpha) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.globalCompositeOperation = 'overlay';
  ctx.scale(2, 2);
  ctx.fillStyle = ctx.createPattern(tiles[Math.floor(t * 15) % tiles.length], 'repeat');
  ctx.fillRect(0, 0, W / 2, H / 2);
  ctx.restore();
}
function scanlines(ctx, alpha) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = ctx.createPattern(lines, 'repeat');
  ctx.fillRect(0, 0, W, H);
  ctx.restore();
}
function vignette(ctx, strength) {
  const g = ctx.createRadialGradient(W / 2, H / 2, Math.max(W, H) * 0.28, W / 2, H / 2, Math.max(W, H) * 0.62);
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(1, `rgba(0,0,0,${strength})`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
}
// Redraw the current picture through a CSS filter.
function refilter(ctx, filter) {
  tctx.drawImage(ctx.canvas, 0, 0);
  ctx.save();
  ctx.filter = filter;
  ctx.drawImage(tmp, 0, 0);
  ctx.restore();
}
function split(ctx, px) {
  // Shift red and blue apart: isolate each channel by multiplying, then add them back.
  tctx.drawImage(ctx.canvas, 0, 0);
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, W, H);
  for (const [color, dx] of [['#f00', -px], ['#0f0', 0], ['#00f', px]]) {
    chan.globalCompositeOperation = 'source-over';
    chan.drawImage(tmp, 0, 0);
    chan.globalCompositeOperation = 'multiply';
    chan.fillStyle = color;
    chan.fillRect(0, 0, W, H);
    ctx.globalCompositeOperation = 'lighter';
    ctx.drawImage(chan.canvas, dx, 0);
  }
  ctx.globalCompositeOperation = 'source-over';
}
const looks = {
  Film(ctx, t) { refilter(ctx, 'contrast(1.08) saturate(0.85) sepia(0.22) brightness(1.03)'); noise(ctx, t, 0.22); vignette(ctx, 0.45); },
  Mono(ctx, t) { refilter(ctx, 'grayscale(1) contrast(1.2)'); noise(ctx, t, 0.12); },
  VHS(ctx, t) {
    refilter(ctx, 'saturate(1.35) contrast(0.95) brightness(1.05) blur(1px)');
    split(ctx, 7);
    const y = ((t * 260) % (H + 300)) - 150;
    tctx.drawImage(ctx.canvas, 0, 0);
    ctx.drawImage(tmp, 0, Math.max(0, y), W, 60, 18, Math.max(0, y), W, 60);
    ctx.fillStyle = 'rgba(255,255,255,.07)';
    ctx.fillRect(0, y, W, 60);
    scanlines(ctx, 0.14); noise(ctx, t, 0.25);
  },
  CRT(ctx, t) { refilter(ctx, 'contrast(1.15) saturate(1.25) brightness(1.15)'); split(ctx, 3); scanlines(ctx, 0.38); vignette(ctx, 0.75); ctx.fillStyle = `rgba(255,255,255,${0.02 + 0.02 * Math.sin(t * 50)})`; ctx.fillRect(0, 0, W, H); },
  Leak(ctx, t) {
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    for (const [cx, cy, r, c] of [
      [W * (0.05 + 0.15 * Math.sin(t * 0.7)), H * (0.25 + 0.1 * Math.cos(t * 0.5)), H * 0.42, '255,120,30'],
      [W * (1 + 0.12 * Math.cos(t * 0.6)), H * (0.75 + 0.12 * Math.sin(t * 0.4)), H * 0.36, '255,50,80'],
    ]) {
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
      g.addColorStop(0, `rgba(${c},.75)`); g.addColorStop(1, `rgba(${c},0)`);
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    }
    ctx.restore();
  },
  Dream(ctx) { refilter(ctx, 'saturate(1.2) brightness(1.05)'); glow(ctx, 0.75); ctx.fillStyle = 'rgba(255,170,210,.10)'; ctx.fillRect(0, 0, W, H); },
  Neon(ctx, t) { refilter(ctx, `saturate(2.4) contrast(1.25) hue-rotate(${Math.sin(t * 0.8) * 40}deg)`); glow(ctx, 0.5); vignette(ctx, 0.5); },
  Pixel(ctx) {
    const w = W / 12, h = H / 12;
    tctx.drawImage(ctx.canvas, 0, 0, w, h);
    ctx.save(); ctx.imageSmoothingEnabled = false; ctx.drawImage(tmp, 0, 0, w, h, 0, 0, W, H); ctx.restore();
  },
  Glitch(ctx, t, kick) {
    split(ctx, 4 + Math.round(kick * 22));
    if (kick < 0.35) return;
    tctx.drawImage(ctx.canvas, 0, 0);
    const r = rand(Math.floor(t * 20) + 3);
    r();
    for (let i = 0; i < 7; i++) { const y = r() * H, h = 20 + r() * 110; ctx.drawImage(tmp, 0, y, W, h, (r() - 0.5) * 220 * kick, y, W, h); }
  },
};

function glow(ctx, amount) {
  if (amount <= 0) return;
  sctx.filter = 'brightness(0.9) contrast(1.5) blur(6px)';
  sctx.drawImage(ctx.canvas, 0, 0, small.width, small.height);
  sctx.filter = 'none';
  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  ctx.globalAlpha = amount;
  ctx.drawImage(small, 0, 0, W, H);
  ctx.restore();
}

/* ---------- text ---------- */

export function textDefaults(item) {
  return {
    x: item.x ?? 0.5,
    y: item.y ?? 0.18,
    align: item.align || 'center',
    maxW: item.maxW ?? 0.84,
    font: item.font || 'Segoe UI',
    weight: item.weight ?? 800,
    lineH: item.lineH ?? 1.22,
    opacity: item.opacity ?? 1,
    strokeColor: item.strokeColor || '#000000',
    strokeW: item.strokeW ?? 0.2,
    boxColor: item.boxColor || null,
    boxRadius: item.boxRadius ?? 14,
    pad: item.pad ?? 28,
    rotate: item.rotate ?? 0,
    size: item.size ?? 84,
    style: item.style || 'Outline',
    move: item.move || 'None',
    color: item.color || '#ffffff',
  };
}

export function wrapText(ctx, text, max) {
  const out = [];
  for (const para of String(text).replace(/\r\n/g, '\n').split('\n')) {
    const trimmed = para.trim();
    if (!trimmed) { out.push(''); continue; }
    let line = '';
    for (const word of trimmed.split(/\s+/)) {
      const next = line ? line + ' ' + word : word;
      if (line && ctx.measureText(next).width > max) { out.push(line); line = word; } else line = next;
    }
    if (line) out.push(line);
  }
  return out;
}

export function measureTextBox(ctx, item, w = W, h = H) {
  const d = textDefaults(item);
  const raw = String(item.text ?? '');
  const text = raw.trim() ? raw : ' ';
  const fontSpec = `${d.weight} ${d.size}px "${d.font}", sans-serif`;
  ctx.save();
  ctx.font = fontSpec;
  const maxPx = Math.max(d.size, w * d.maxW);
  const rows = wrapText(ctx, text, maxPx);
  const lh = d.size * d.lineH;
  let widest = 0;
  for (const r of rows) widest = Math.max(widest, ctx.measureText(r || ' ').width);
  ctx.restore();

  const isBox = d.style.endsWith('box');
  const padX = isBox ? d.pad : d.style === 'Outline' ? d.size * d.strokeW * 0.5 : 0;
  const padY = isBox ? 2 : d.style === 'Outline' ? d.size * d.strokeW * 0.5 : 0;
  const boxW = Math.max(d.size * 0.6, widest + padX * 2);
  const boxH = Math.max(lh, rows.length * lh + padY * 2);
  const ax = d.x * w;
  const ay = d.y * h;
  const left = d.align === 'left' ? ax - padX : d.align === 'right' ? ax - widest - padX : ax - boxW / 2;
  const top = ay - boxH / 2;
  return {
    d, fontSpec, rows, lh, widest, padX, padY,
    ax, ay,
    left, top, right: left + boxW, bottom: top + boxH,
    cx: left + boxW / 2, cy: ay,
    w: boxW, h: boxH,
  };
}

export function brandBox(ctx, name, w = W, h = H) {
  if (!name) return null;
  ctx.save();
  ctx.font = '700 40px "Segoe UI", sans-serif';
  const tw = ctx.measureText(name).width;
  ctx.restore();
  const bh = 48, cx = w / 2, cy = h * 0.075;
  return { left: cx - tw / 2, right: cx + tw / 2, top: cy - bh / 2, bottom: cy + bh / 2, cx, cy, w: tw, h: bh };
}

export function drawText(ctx, item, age = 9) {
  if (!String(item.text ?? '').trim()) return;
  const m = measureTextBox(ctx, item, W, H);
  const { d, rows, lh, ax, ay, cx, cy } = m;
  ctx.save();
  const p = Math.min(1, Math.max(0, age / 0.3)), ease = 1 - (1 - p) ** 3;
  ctx.globalAlpha = d.opacity;
  if (d.move === 'Fade') ctx.globalAlpha *= p;
  if (d.move === 'Slide') { ctx.globalAlpha *= p; ctx.translate(0, (1 - ease) * 140); }
  if (d.rotate) { ctx.translate(cx, cy); ctx.rotate((d.rotate * Math.PI) / 180); ctx.translate(-cx, -cy); }
  if (d.move === 'Pop') {
    const k = p < 1 ? ease * (1 + 0.25 * Math.sin(p * Math.PI)) : 1;
    ctx.translate(cx, cy); ctx.scale(k, k); ctx.translate(-cx, -cy);
  }
  ctx.font = m.fontSpec;
  ctx.textAlign = d.align;
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  const isBox = d.style.endsWith('box');
  let budget = d.move === 'Type' ? Math.floor(Math.max(0, age) * 22) + 1 : Infinity;
  rows.forEach((full, i) => {
    const row = full.slice(0, Math.max(0, budget));
    budget -= full.length + 1;
    if (!row) return;
    const y = ay + (i - (rows.length - 1) / 2) * lh;
    const w = ctx.measureText(row).width;
    const rx = d.align === 'left' ? ax : d.align === 'right' ? ax - w : ax - w / 2;
    if (isBox) {
      ctx.fillStyle = d.boxColor || (d.style === 'Dark box' ? 'rgba(12,14,10,.88)' : '#fff');
      ctx.beginPath(); ctx.roundRect(rx - d.pad, y - lh / 2 - 1, w + d.pad * 2, lh + 2, d.boxRadius); ctx.fill();
    } else if (d.style === 'Outline') {
      ctx.strokeStyle = d.strokeColor; ctx.lineWidth = d.size * d.strokeW; ctx.strokeText(row, ax, y);
    } else {
      ctx.shadowColor = 'rgba(0,0,0,.6)'; ctx.shadowBlur = 18;
    }
    ctx.fillStyle = d.style === 'Light box' && !d.boxColor && d.color.toLowerCase() === '#ffffff' ? '#111' : d.color;
    ctx.fillText(row, ax, y);
  });
  ctx.restore();
}

export function drawTexts(ctx, edit, t, hideTextIndex = -1) {
  resize(ctx.canvas.width, ctx.canvas.height);
  const rel = (t - edit.start) / edit.speed;
  edit.texts.forEach((item, i) => {
    if (i === hideTextIndex) return;
    if (rel >= item.from - 1e-3 && (item.to == null || rel < item.to)) drawText(ctx, item, rel - item.from);
  });
}

/* ---------- extras ---------- */

function brand(ctx, name) {
  ctx.save();
  ctx.font = '700 40px "Segoe UI", sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.shadowColor = 'rgba(0,0,0,.8)'; ctx.shadowBlur = 12; ctx.fillStyle = 'rgba(255,255,255,.88)';
  ctx.fillText(name, W / 2, H * 0.075);
  ctx.restore();
}
function waveStrip(ctx, audio, t, color) {
  const v = bands(audio.samples, audio.rate, t), gap = (W * 0.7) / BARS;
  ctx.save();
  ctx.lineCap = 'round'; ctx.lineWidth = gap * 0.55; ctx.strokeStyle = color; ctx.shadowColor = 'rgba(0,0,0,.7)'; ctx.shadowBlur = 10;
  for (let i = 0; i < BARS; i++) { const x = W * 0.15 + (i + 0.5) * gap, y = 3 + v[i] * 75; ctx.beginPath(); ctx.moveTo(x, H * 0.86 - y); ctx.lineTo(x, H * 0.86 + y); ctx.stroke(); }
  ctx.restore();
}

/* ---------- whole frame ---------- */

// sx and sw pick a vertical slice of the source.
function fill(ctx, src, sw, sh, w, h, zoom = 1, sx = 0) {
  const s = Math.max(w / sw, h / sh) * zoom;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, sx, 0, sw, sh, (w - sw * s) / 2, (h - sh * s) / 2, sw * s, sh * s);
}
function whole(ctx, src, sw, sh, sx) {
  sctx.filter = 'blur(10px) brightness(0.55)';
  fill(sctx, src, sw, sh, small.width, small.height, 1.15, sx);
  sctx.filter = 'none';
  ctx.drawImage(small, 0, 0, W, H);
  const s = Math.min(W / sw, H / sh);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, sx, 0, sw, sh, (W - sw * s) / 2, (H - sh * s) / 2, sw * s, sh * s);
}

// Full-width takes carry a strip: which slice the frame showed, which can differ between parts. Following slides that slice with the playhead.
export function slice(strip, edit, t, pw) {
  if (!strip) return [0, pw];
  const sw = strip.w * pw;
  const sx = edit.follow && edit.line ? lineAt(edit.line, t) * pw - edit.linePos * sw : (strip.cuts?.findLast((c) => c.t <= t + 1e-3)?.x ?? strip.x) * pw;
  return [Math.min(pw - sw, Math.max(0, sx)), sw];
}

// t is clip time; edit.start is where the reel begins. The target canvas decides the size.
export function drawFrame(ctx, { picture, pw, ph, audio, edit, art, strip, t, hideTextIndex = -1, baseOnly = false }) {
  resize(ctx.canvas.width, ctx.canvas.height);
  const kick = kickAt(audio, t);
  if (edit.bg === 'visual') visualizer(ctx, audio, t, edit, art);
  else if (picture && pw) {
    const [sx, sw] = slice(edit.bg === 'screen' ? strip : null, edit, t, pw);
    if (edit.fit === 'whole') whole(ctx, picture, sw, ph, sx); else fill(ctx, picture, sw, ph, W, H, 1, sx);
  }
  else { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H); }
  const power = kick * edit.motion;
  if (edit.move !== 'None' && power > 0.01) {
    tctx.drawImage(ctx.canvas, 0, 0);
    if (edit.move === 'Flash') { ctx.fillStyle = `rgba(255,255,255,${power * 0.45})`; ctx.fillRect(0, 0, W, H); }
    else {
      const z = 1 + power * (edit.move === 'Zoom' ? 0.14 : 0.06), shake = edit.move === 'Shake' ? power * 26 : 0;
      ctx.drawImage(tmp, (W - W * z) / 2 + Math.sin(t * 91) * shake, (H - H * z) / 2 + Math.cos(t * 77) * shake, W * z, H * z);
    }
  }
  looks[edit.look]?.(ctx, t, kick);
  glow(ctx, edit.glow);
  if (edit.wave) waveStrip(ctx, audio, t, edit.accent);
  if (edit.brand) brand(ctx, edit.brand);
  if (!baseOnly) drawTexts(ctx, edit, t, hideTextIndex);
  if (edit.bar) { ctx.fillStyle = edit.accent; ctx.fillRect(0, H - 12, W * Math.min(1, Math.max(0, (t - edit.start) / (edit.end - edit.start))), 12); }
}
