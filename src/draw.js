// One drawing routine for both the preview and the export, so what you see is what you get.
import { kickAt } from './sound.js';
import { filtered } from './filter.js';
import { lineAt } from './follow.js';
import { bands, visualizer, BARS } from './visuals.js';

export const FORMATS = { '9:16': [1080, 1920], '4:5': [1080, 1350], '1:1': [1080, 1080], '16:9': [1920, 1080] };
export const LOOKS = ['None', 'Film', 'Mono', 'VHS', 'CRT', 'Leak', 'Dream', 'Neon', 'Pixel', 'Glitch'];
export const STYLES = ['Outline', 'Plain', 'Dark box', 'Light box'];
export const MOVES = ['None', 'Pop', 'Fade', 'Slide', 'Type'];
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
  filtered(ctx, filter, () => ctx.drawImage(tmp, 0, 0));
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
  filtered(sctx, 'brightness(0.9) contrast(1.5) blur(6px)', () => sctx.drawImage(ctx.canvas, 0, 0, small.width, small.height));
  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  ctx.globalAlpha = amount;
  ctx.drawImage(small, 0, 0, W, H);
  ctx.restore();
}

/* ---------- text ---------- */

function wrap(ctx, text, max) {
  const out = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    const next = line ? line + ' ' + word : word;
    if (line && ctx.measureText(next).width > max) { out.push(line); line = word; } else line = next;
  }
  if (line) out.push(line);
  return out;
}

export function drawText(ctx, item, age = 9) {
  if (!item.text.trim()) return;
  ctx.save();
  const p = Math.min(1, Math.max(0, age / 0.3)), ease = 1 - (1 - p) ** 3;
  if (item.move === 'Fade') ctx.globalAlpha = p;
  if (item.move === 'Slide') { ctx.globalAlpha = p; ctx.translate(0, (1 - ease) * 140); }
  if (item.move === 'Pop') { const k = p < 1 ? ease * (1 + 0.25 * Math.sin(p * Math.PI)) : 1; ctx.translate(W / 2, item.y * H); ctx.scale(k, k); ctx.translate(-W / 2, -item.y * H); }
  ctx.font = `800 ${item.size}px "Segoe UI", system-ui, sans-serif`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
  const rows = wrap(ctx, item.text.trim(), W * 0.84), lh = item.size * 1.22;
  let budget = item.move === 'Type' ? Math.floor(Math.max(0, age) * 22) + 1 : Infinity;
  rows.forEach((full, i) => {
    const row = full.slice(0, Math.max(0, budget));
    budget -= full.length;
    if (!row) return;
    const y = item.y * H + (i - (rows.length - 1) / 2) * lh, w = ctx.measureText(row).width;
    if (item.style.endsWith('box')) {
      ctx.fillStyle = item.style === 'Dark box' ? 'rgba(12,14,10,.88)' : '#fff';
      ctx.beginPath(); ctx.roundRect(W / 2 - w / 2 - 28, y - lh / 2 - 1, w + 56, lh + 2, 14); ctx.fill();
    } else if (item.style === 'Outline') {
      ctx.strokeStyle = '#000'; ctx.lineWidth = item.size * 0.2; ctx.strokeText(row, W / 2, y);
    } else { ctx.shadowColor = 'rgba(0,0,0,.6)'; ctx.shadowBlur = 18; }
    ctx.fillStyle = item.style === 'Light box' && item.color.toLowerCase() === '#ffffff' ? '#111' : item.color;
    ctx.fillText(row, W / 2, y);
  });
  ctx.restore();
}

/* ---------- extras ---------- */

function brand(ctx, name) {
  ctx.save();
  ctx.font = '700 40px "Segoe UI", system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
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
  filtered(sctx, 'blur(10px) brightness(0.55)', () => fill(sctx, src, sw, sh, small.width, small.height, 1.15, sx));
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
export function drawFrame(ctx, { picture, pw, ph, audio, edit, art, strip, t }) {
  resize(ctx.canvas.width, ctx.canvas.height);
  const kick = kickAt(audio, t), rel = (t - edit.start) / edit.speed;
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
  for (const item of edit.texts) if (rel >= item.from - 1e-3 && (item.to == null || rel < item.to)) drawText(ctx, item, rel - item.from);
  if (edit.bar) { ctx.fillStyle = edit.accent; ctx.fillRect(0, H - 12, W * Math.min(1, Math.max(0, (t - edit.start) / (edit.end - edit.start))), 12); }
}
