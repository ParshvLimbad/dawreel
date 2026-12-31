// Pictures drawn from the sound alone. Everything is computed from the samples around time t, so the export
// matches the preview exactly and any moment can be drawn on its own.
import { filtered } from './filter';
import { fft, kickAt, shiftKey } from './sound';
import type { ClipAudio, EditState, VizKey } from '../types/project';

export const VIZ: readonly VizKey[] = [
  'Ring',
  'Bars',
  'Scope',
  'Vinyl',
  'Cassette',
  'Speakers',
  'Skyline',
  'Ridges',
  'Piano',
  'Card',
];
export const BARS = 40;
const N = 2048;

export function bands(samples: Float32Array, rate: number, t: number): Float32Array {
  const re = new Float32Array(N);
  const im = new Float32Array(N);
  const start = Math.round(t * rate) - N / 2;
  for (let i = 0; i < N; i++) {
    re[i] = (samples[start + i] || 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
  }
  fft(re, im);
  const out = new Float32Array(BARS);
  for (let b = 0; b < BARS; b++) {
    const lo = Math.max(1, Math.floor((40 * 300 ** (b / BARS) * N) / rate));
    const hi = Math.max(lo + 1, Math.floor((40 * 300 ** ((b + 1) / BARS) * N) / rate));
    let m = 0;
    for (let i = lo; i < hi && i < N / 2; i++) m = Math.max(m, Math.hypot(re[i], im[i]));
    const db = 20 * Math.log10(m / (N / 4) + 1e-6) + b * 0.45;
    out[b] = Math.min(1, Math.max(0, (db + 62) / 56));
  }
  return out;
}

const LOW = 48;
const KEYS = 36;
const M = 8192;
function notes(samples: Float32Array, rate: number, t: number): Float32Array {
  const re = new Float32Array(M);
  const im = new Float32Array(M);
  const start = Math.round(t * rate) - M / 2;
  const out = new Float32Array(KEYS);
  for (let i = 0; i < M; i++) {
    re[i] = (samples[start + i] || 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / M));
  }
  fft(re, im);
  let top = 0;
  for (let k = 0; k < KEYS; k++) {
    const f = 440 * 2 ** ((LOW + k - 69) / 12);
    const lo = Math.round((f * 2 ** (-1 / 24) * M) / rate);
    const hi = Math.max(lo, Math.round((f * 2 ** (1 / 24) * M) / rate));
    for (let i = lo; i <= hi; i++) out[k] = Math.max(out[k], Math.hypot(re[i], im[i]));
    top = Math.max(top, out[k]);
  }
  if (top < (M / 4) * 0.004) return out.fill(0);
  return out.map((v, k) =>
    v < (out[k - 1] || 0) || v < (out[k + 1] || 0) ? 0 : Math.max(0, 1 + (20 * Math.log10(v / top)) / 16),
  );
}

const kept = new WeakMap<Float32Array, Map<string, Float32Array>>();

export const SPEC_HOP = 240; // frames per second for silky-smooth scrolling spectrum waveform

export interface SpectrumData {
  low: Float32Array;
  mid: Float32Array;
  high: Float32Array;
  peak: Float32Array;
  norm: number;
}

const specCache = new WeakMap<Float32Array, SpectrumData>();

function smoothEnvelope(src: Float32Array, passes = 2): Float32Array {
  let cur = src;
  const n = src.length;
  for (let p = 0; p < passes; p++) {
    const next = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const a = cur[Math.max(0, i - 1)];
      const b = cur[i];
      const c = cur[Math.min(n - 1, i + 1)];
      next[i] = a * 0.25 + b * 0.5 + c * 0.25;
    }
    cur = next;
  }
  return cur;
}

/**
 * High-resolution 3-band crossover envelope (cached per audio clip) for the
 * full-width scrolling spectrum waveform overlay. Gently smoothed for
 * alias-free, fluid scrolling at 60 fps in both preview and MP4 export.
 */
export function spectrumData(audio: ClipAudio): SpectrumData {
  const cached = specCache.get(audio.samples);
  if (cached) return cached;

  const { samples, rate } = audio;
  const step = rate / SPEC_HOP;
  const n = Math.max(1, Math.floor(samples.length / step));
  const rawLow = new Float32Array(n);
  const rawMid = new Float32Array(n);
  const rawHigh = new Float32Array(n);
  const peak = new Float32Array(n);

  // 2-pole lowpass (~240 Hz) isolates bass/kick; 1-pole (~2600 Hz) splits mid vs high.
  const kLow = 1 - Math.exp((-2 * Math.PI * 240) / rate);
  const kMid = 1 - Math.exp((-2 * Math.PI * 2600) / rate);
  let lpL1 = 0;
  let lpL2 = 0;
  let lpM = 0;

  for (let i = 0; i < n; i++) {
    const from = Math.floor(i * step);
    const to = Math.max(from + 1, Math.floor((i + 1) * step));
    let pL = 0;
    let pM = 0;
    let pH = 0;
    let pAll = 0;
    let sL = 0;
    let sM = 0;
    let sH = 0;
    for (let j = from; j < to; j++) {
      const s = samples[j] || 0;
      lpL1 += kLow * (s - lpL1);
      lpL2 += kLow * (lpL1 - lpL2);
      lpM += kMid * (s - lpM);
      const lo = lpL2;
      const md = lpM - lpL2;
      const hi = s - lpM;
      const aL = Math.abs(lo);
      const aM = Math.abs(md);
      const aH = Math.abs(hi);
      const aAll = Math.abs(s);
      if (aL > pL) pL = aL;
      if (aM > pM) pM = aM;
      if (aH > pH) pH = aH;
      if (aAll > pAll) pAll = aAll;
      sL += lo * lo;
      sM += md * md;
      sH += hi * hi;
    }
    const cnt = to - from;
    // RMS-weighted blend keeps envelopes continuous & punchy without jagged needle spikes.
    rawLow[i] = pL * 0.35 + Math.sqrt(sL / cnt) * 0.85;
    rawMid[i] = (pM * 0.35 + Math.sqrt(sM / cnt) * 0.85) * 1.35;
    rawHigh[i] = (pH * 0.35 + Math.sqrt(sH / cnt) * 0.85) * 2.15;
    peak[i] = pAll;
  }

  const low = smoothEnvelope(rawLow, 2);
  const mid = smoothEnvelope(rawMid, 2);
  const high = smoothEnvelope(rawHigh, 2);

  let maxEnv = 1e-4;
  for (let i = 0; i < n; i++) {
    const m = Math.max(low[i], mid[i], high[i]);
    if (m > maxEnv) maxEnv = m;
  }

  const data: SpectrumData = { low, mid, high, peak, norm: Math.max(0.08, maxEnv) };
  specCache.set(audio.samples, data);
  return data;
}
function past(
  audio: ClipAudio,
  kind: string,
  fn: (samples: Float32Array, rate: number, t: number) => Float32Array,
  i: number,
  step: number,
): Float32Array {
  let all = kept.get(audio.samples);
  if (!all) {
    all = new Map();
    kept.set(audio.samples, all);
  }
  const key = `${kind}${i}`;
  let hit = all.get(key);
  if (!hit) {
    if (all.size > 6000) all.clear();
    hit = fn(audio.samples, audio.rate, i * step);
    all.set(key, hit);
  }
  return hit;
}

type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

const cover = (ctx: Ctx2D, img: ImageBitmap, x: number, y: number, w: number, h: number) => {
  const s = Math.max(w / img.width, h / img.height);
  ctx.drawImage(img, x + (w - img.width * s) / 2, y + (h - img.height * s) / 2, img.width * s, img.height * s);
};
const mean = (v: Float32Array, a: number, b: number) => {
  let s = 0;
  for (let i = a; i < b; i++) s += v[i];
  return s / (b - a);
};
const disc = (ctx: Ctx2D, x: number, y: number, r: number) => {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
};
const box = (ctx: Ctx2D, x: number, y: number, w: number, h: number, r: number | number[]) => {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
};
const fmtClock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

function fitText(ctx: Ctx2D, text: string, x: number, y: number, max: number, size: number, weight = 700) {
  ctx.font = `${weight} ${size}px "Segoe UI", system-ui, sans-serif`;
  const w = ctx.measureText(text).width;
  if (w > max) ctx.font = `${weight} ${(size * max) / w}px "Segoe UI", system-ui, sans-serif`;
  ctx.fillText(text, x, y);
}

function facts(edit: EditState): string {
  const bpm = edit.bpm ? `${Math.round(edit.bpm * edit.speed)} BPM` : '';
  return [edit.artist, bpm, edit.key && shiftKey(edit.key, edit.speed)].filter(Boolean).join('  ·  ');
}

let smallCanvas: OffscreenCanvas | null = null;
let smallCtx: OffscreenCanvasRenderingContext2D | null = null;
function getSmall() {
  if (!smallCanvas) {
    smallCanvas = new OffscreenCanvas(180, 320);
    smallCtx = smallCanvas.getContext('2d')!;
  }
  return { small: smallCanvas, sctx: smallCtx! };
}

interface VizDrawArgs {
  audio: ClipAudio;
  v: Float32Array;
  kick: number;
  t: number;
  art: ImageBitmap | null;
  color: string;
  edit: EditState;
  wave: (width: number, height: number, points: number, step: number) => void;
  W: number;
  H: number;
  s: number;
  done: number;
}

const drawMap: Record<VizKey, (ctx: Ctx2D, args: VizDrawArgs) => void> = {
  Bars(ctx, { v, W, H }) {
    const gap = (W * 0.86) / BARS;
    const top = Math.min(H * 0.3, 520);
    ctx.lineWidth = gap * 0.6;
    for (let i = 0; i < BARS; i++) {
      const x = (i - (BARS - 1) / 2) * gap;
      const y = 6 + v[i] * top;
      ctx.beginPath();
      ctx.moveTo(x, -y);
      ctx.lineTo(x, y);
      ctx.stroke();
    }
  },
  Scope(ctx, { wave, color, W, H }) {
    ctx.shadowColor = color;
    ctx.shadowBlur = 40;
    ctx.lineWidth = 8;
    wave(W * 0.9, Math.min(H * 0.4, 600), 480, 4);
  },
  Ring(ctx, { v, kick, art, t, wave, s }) {
    ctx.scale(s, s);
    const r = 215 + kick * 45;
    ctx.lineWidth = 13;
    for (let i = 0; i < BARS * 2; i++) {
      const b = i < BARS ? i : BARS * 2 - 1 - i;
      ctx.save();
      ctx.rotate(((i + 0.5) / (BARS * 2)) * Math.PI * 2 + Math.PI);
      ctx.globalAlpha = 0.45 + v[b] * 0.55;
      ctx.beginPath();
      ctx.moveTo(0, -r - 24);
      ctx.lineTo(0, -r - 26 - v[b] * 250);
      ctx.stroke();
      ctx.restore();
    }
    disc(ctx, 0, 0, r);
    if (art) {
      ctx.clip();
      ctx.rotate(t * 0.35);
      cover(ctx, art, -r, -r, r * 2, r * 2);
    } else {
      ctx.fill();
      ctx.strokeStyle = '#14180a';
      ctx.lineWidth = 9;
      wave(r * 1.3, r * 0.6, 120, 8);
    }
  },
  Vinyl(ctx, { audio, t, kick, art, color, s, done }) {
    ctx.scale(s, s);
    const R = 390;
    ctx.save();
    ctx.scale(1 + kick * 0.018, 1 + kick * 0.018);
    ctx.shadowColor = '#000';
    ctx.shadowBlur = 60;
    ctx.shadowOffsetY = 24;
    ctx.fillStyle = '#0c0d0c';
    disc(ctx, 0, 0, R);
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.lineWidth = 2;
    for (let k = 0; k < 13; k++) {
      const now = Math.floor(t * 20) - k;
      const level = mean(past(audio, 'b', bands, now, 1 / 20), 0, 12);
      const r = R - 26 - k * 16;
      ctx.strokeStyle = k < 2 ? color : `rgba(235,240,225,${0.26 - k * 0.014})`;
      ctx.beginPath();
      for (let a = 0; a <= 120; a++) {
        const g = (a / 120) * Math.PI * 2;
        const q = r + Math.sin(g * (9 + (k % 3) * 2) + t * 3) * level * 7;
        if (a) ctx.lineTo(Math.cos(g) * q, Math.sin(g) * q);
        else ctx.moveTo(Math.cos(g) * q, Math.sin(g) * q);
      }
      ctx.stroke();
    }
    const sheen = ctx.createConicGradient(0.6, 0, 0);
    for (const [at, a] of [[0, 0], [0.09, 0.16], [0.18, 0], [0.5, 0], [0.59, 0.16], [0.68, 0], [1, 0]] as const) {
      sheen.addColorStop(at, `rgba(255,255,255,${a})`);
    }
    ctx.fillStyle = sheen;
    disc(ctx, 0, 0, R - 6);
    ctx.fill();
    ctx.rotate(t * 3.49);
    disc(ctx, 0, 0, 150);
    ctx.save();
    ctx.clip();
    if (art) cover(ctx, art, -150, -150, 300, 300);
    else {
      ctx.fillStyle = color;
      ctx.fillRect(-150, -150, 300, 300);
      ctx.fillStyle = '#10130f';
      ctx.fillRect(-150, 34, 300, 10);
      ctx.fillRect(-150, 58, 300, 5);
      disc(ctx, 0, -78, 24);
      ctx.fill();
    }
    ctx.restore();
    ctx.fillStyle = '#0c0d0c';
    disc(ctx, 0, 0, 13);
    ctx.fill();
    ctx.restore();
    ctx.translate(400, -400);
    ctx.rotate(0.34 + done * 0.24);
    ctx.strokeStyle = '#d9ddd2';
    ctx.lineWidth = 13;
    ctx.beginPath();
    ctx.moveTo(0, -30);
    ctx.lineTo(0, 455);
    ctx.lineTo(-26, 520);
    ctx.stroke();
    ctx.fillStyle = '#d9ddd2';
    disc(ctx, 0, 0, 40);
    ctx.fill();
    ctx.fillStyle = '#262b23';
    disc(ctx, 0, 0, 19);
    ctx.fill();
    ctx.translate(-28, 526);
    ctx.rotate(0.38);
    box(ctx, -18, -14, 36, 66, 7);
    ctx.fillStyle = color;
    ctx.fill();
  },
  Cassette(ctx, { v, t, art, color, s, done, edit, kick }) {
    ctx.scale(s, s);
    ctx.rotate(Math.sin(t * 0.9) * 0.012);
    const w = 860;
    const h = 550;
    ctx.shadowColor = '#000';
    ctx.shadowBlur = 60;
    ctx.shadowOffsetY = 24;
    ctx.fillStyle = '#23271f';
    box(ctx, -w / 2, -h / 2, w, h, 34);
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.strokeStyle = '#3c4336';
    ctx.lineWidth = 4;
    ctx.stroke();
    for (const [x, y] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
      ctx.fillStyle = '#12150f';
      disc(ctx, x * (w / 2 - 28), y * (h / 2 - 28), 10);
      ctx.fill();
    }
    box(ctx, -w / 2 + 52, -h / 2 + 40, w - 104, 350, 18);
    ctx.save();
    ctx.clip();
    if (art) cover(ctx, art, -w / 2 + 52, -h / 2 + 40, w - 104, 350);
    else {
      ctx.fillStyle = '#eee9d8';
      ctx.fillRect(-w / 2, -h / 2, w, h);
      ctx.fillStyle = color;
      ctx.fillRect(-w / 2, -12, w, 40);
      ctx.globalAlpha = 0.55;
      ctx.fillRect(-w / 2, 38, w, 20);
      ctx.globalAlpha = 1;
    }
    ctx.restore();
    ctx.fillStyle = art ? 'rgba(16,19,15,.8)' : 'transparent';
    ctx.fillRect(-w / 2 + 52, -h / 2 + 40, w - 104, 104);
    ctx.fillStyle = art ? '#fff' : '#1a1d17';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    fitText(ctx, edit.artist || edit.title || 'Side A', -w / 2 + 84, -h / 2 + 92, w - 170, 50, 650);
    box(ctx, -230, -66, 460, 150, 75);
    ctx.fillStyle = '#12150f';
    ctx.fill();
    ctx.save();
    ctx.clip();
    for (const [x, full] of [[-155, 1 - done], [155, done]] as const) {
      const r = Math.sqrt(52 * 52 + full * (140 * 140 - 52 * 52));
      ctx.fillStyle = '#4a3326';
      disc(ctx, x, 9, r);
      ctx.fill();
      ctx.save();
      ctx.translate(x, 9);
      ctx.rotate(-t * 2.6);
      ctx.fillStyle = '#eee9d8';
      disc(ctx, 0, 0, 50);
      ctx.fill();
      ctx.fillStyle = '#12150f';
      disc(ctx, 0, 0, 27);
      ctx.fill();
      ctx.fillStyle = '#eee9d8';
      for (let k = 0; k < 6; k++) {
        ctx.rotate(Math.PI / 3);
        ctx.fillRect(-5, -30, 10, 13);
      }
      ctx.restore();
    }
    ctx.restore();
    ctx.beginPath();
    ctx.moveTo(-285, h / 2 - 2);
    ctx.lineTo(-250, h / 2 - 104);
    ctx.lineTo(250, h / 2 - 104);
    ctx.lineTo(285, h / 2 - 2);
    ctx.closePath();
    ctx.fillStyle = '#181b15';
    ctx.fill();
    for (let i = 0; i < 20; i++) {
      const level = Math.max(...v.subarray(i * 2, i * 2 + 2));
      for (let k = 0; k < 5; k++) {
        ctx.fillStyle = level * 5 > k + 0.3 ? (k > 3 ? '#ff4b3e' : color) : '#2b3026';
        ctx.fillRect(-228 + i * 23, h / 2 - 26 - k * 16, 16, 10);
      }
    }
    if (kick > 0.5) {
      ctx.fillStyle = '#ff4b3e';
      disc(ctx, w / 2 - 78, -h / 2 + 92, 12);
      ctx.fill();
    }
  },
  Speakers(ctx, { v, kick, color, s, art }) {
    ctx.scale(s, s);
    const low = mean(v, 0, 8);
    const mid = mean(v, 12, 24);
    const high = mean(v, 26, 40);
    ctx.shadowColor = '#000';
    ctx.shadowBlur = 60;
    ctx.shadowOffsetY = 24;
    ctx.fillStyle = '#1d211a';
    box(ctx, -330, -470, 660, 940, 30);
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.strokeStyle = '#3c4336';
    ctx.lineWidth = 4;
    ctx.stroke();
    const cone = (y: number, r: number, push: number, cap: boolean) => {
      ctx.save();
      ctx.translate(0, y);
      ctx.fillStyle = '#0e100d';
      disc(ctx, 0, 0, r + 26);
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineWidth = 5;
      ctx.globalAlpha = 0.3 + push * 0.7;
      disc(ctx, 0, 0, r + 14);
      ctx.stroke();
      ctx.globalAlpha = 1;
      for (let k = 0; k < 8; k++) {
        ctx.fillStyle = '#525a4a';
        ctx.save();
        ctx.rotate((k / 8) * Math.PI * 2 + 0.39);
        disc(ctx, r + 14, 0, 6);
        ctx.fill();
        ctx.restore();
      }
      for (let k = 0; k < 7; k++) {
        const q = r * (0.94 - k * 0.09) * (1 + push * 0.018 * k);
        const l = 14 + k * 4 + push * 14;
        ctx.fillStyle = `hsl(85 9% ${l}%)`;
        disc(ctx, 0, 0, q);
        ctx.fill();
      }
      const c = r * 0.32 * (1 + push * 0.24);
      disc(ctx, 0, 0, c);
      ctx.save();
      ctx.clip();
      if (cap && art) cover(ctx, art, -c, -c, c * 2, c * 2);
      else {
        const g = ctx.createRadialGradient(-c * 0.3, -c * 0.4, 0, 0, 0, c);
        g.addColorStop(0, '#7d8772');
        g.addColorStop(1, '#272c22');
        ctx.fillStyle = g;
        ctx.fillRect(-c, -c, c * 2, c * 2);
      }
      ctx.restore();
      ctx.restore();
    };
    cone(-320, 82, Math.min(1, high * 1.3), false);
    cone(-70, 118, Math.min(1, mid * 1.2), false);
    cone(255, 176, Math.min(1, Math.max(kick, low * 0.7)), true);
  },
  Skyline(ctx, { audio, v, kick, t, color, W, H }) {
    const n = 20;
    const w = (W * 1.02) / n;
    const tall = Math.min(H * 0.38, 640);
    const base = Math.min(H * 0.18, 260);
    ctx.save();
    ctx.shadowColor = color;
    ctx.shadowBlur = 60 + kick * 120;
    disc(ctx, W * 0.2, -tall * 0.86, 74 + kick * 10);
    ctx.fill();
    ctx.restore();
    const before = past(audio, 'b', bands, Math.floor(t * 20) - 2, 1 / 20);
    for (let i = 0; i < n; i++) {
      const level = Math.max(v[i * 2], v[i * 2 + 1], before[i * 2] * 0.85);
      const h = 90 + ((i * 7919) % 13) * 9 + level * tall;
      const x = (i - n / 2) * w;
      const floors = Math.floor(h / 34);
      ctx.fillStyle = '#1b1f19';
      ctx.fillRect(x + 2, base - h, w - 4, h);
      for (let f = 0; f < floors; f++) {
        for (let c = 0; c < 2; c++) {
          const lit = ((i * 31 + f * 17 + c * 7 + Math.floor(t * 1.5 + i * 0.37)) % 10) / 10 < 0.35 + level * 0.6;
          ctx.globalAlpha = lit ? 0.35 + level * 0.65 : 0.07;
          ctx.fillStyle = color;
          ctx.fillRect(x + w * (0.2 + c * 0.34), base - h + 14 + f * 34, w * 0.24, 17);
        }
      }
      ctx.globalAlpha = 0.16;
      ctx.fillStyle = color;
      ctx.fillRect(x + 6 + Math.sin(t * 2 + i) * 5, base + 12, w - 12, h * 0.42);
      ctx.globalAlpha = 1;
    }
    ctx.fillStyle = '#0b0e09';
    for (let k = 0; k < 14; k++) ctx.fillRect(-W / 2, base + 22 + k * 24 + ((t * 14) % 24), W, 3 + k * 0.9);
    ctx.fillStyle = color;
    ctx.globalAlpha = 0.6;
    ctx.fillRect(-W / 2, base, W, 3);
  },
  Ridges(ctx, { audio, t, color, W, H }) {
    const rows = 26;
    const high = Math.min(H * 0.6, 980);
    const now = t * 14;
    const first = Math.floor(now);
    const wide = W * 0.8;
    ctx.lineWidth = 4;
    for (let k = rows - 1; k >= 0; k--) {
      const b = past(audio, 'b', bands, first - k, 1 / 14);
      const y = high / 2 - ((k + now - first) / rows) * high;
      const near = 1 - k / rows;
      ctx.beginPath();
      ctx.moveTo(-wide / 2, y);
      for (let i = 0; i <= 80; i++) {
        const p = i / 80;
        const q = Math.abs(p - 0.5) * 2;
        const at = q * (BARS - 1);
        const j = Math.floor(at);
        const level = b[j] + ((b[j + 1] ?? b[j]) - b[j]) * (at - j);
        ctx.lineTo(
          (p - 0.5) * wide,
          y - level * level * 190 * (1 - q ** 3) - Math.sin(p * 37 + (first - k) * 2.4) * level * 9,
        );
      }
      ctx.fillStyle = '#0b0e09';
      ctx.fill();
      ctx.globalAlpha = 0.18 + near * 0.82;
      ctx.strokeStyle = k ? '#e8ecdf' : color;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
  },
  Piano(ctx, { audio, t, color, W, H }) {
    const whites = 21;
    const kw = (W * 0.94) / whites;
    const kh = Math.min(H * 0.17, 300);
    const up = Math.min(H * 0.42, 760);
    const y0 = Math.min(H * 0.14, 230);
    const black = [1, 3, 6, 8, 10];
    const now = t * 20;
    const first = Math.floor(now);
    const place = (k: number) => {
      const o = Math.floor(k / 12);
      const n = k % 12;
      const white = [0, 0, 1, 1, 2, 3, 3, 4, 4, 5, 5, 6][n];
      const isBlack = black.includes(n);
      return {
        isBlack,
        x: (o * 7 + white + (isBlack ? 0.68 : 0)) * kw - (whites * kw) / 2,
        w: isBlack ? kw * 0.64 : kw,
      };
    };
    const on = past(audio, 'n', notes, first, 1 / 20);
    for (let r = 0; r < 60; r++) {
      const v = past(audio, 'n', notes, first - r, 1 / 20);
      for (let k = 0; k < KEYS; k++) {
        if (v[k] > 0.25) {
          const p = place(k);
          ctx.globalAlpha = v[k] * (1 - r / 60);
          ctx.fillStyle = p.isBlack ? '#e8ecdf' : color;
          ctx.fillRect(p.x + 4, y0 - ((r + now - first + 1) / 60) * up, p.w - 8, up / 60 + 1);
        }
      }
    }
    ctx.globalAlpha = 1;
    for (const pass of [false, true]) {
      for (let k = 0; k < KEYS; k++) {
        const p = place(k);
        if (p.isBlack !== pass) continue;
        ctx.fillStyle = pass ? '#14170f' : '#e8ecdf';
        box(ctx, p.x + 1.5, y0, p.w - 3, pass ? kh * 0.62 : kh, [0, 0, 8, 8]);
        ctx.fill();
        if (on[k] > 0.25) {
          ctx.save();
          ctx.globalAlpha = on[k];
          ctx.fillStyle = color;
          ctx.shadowColor = color;
          ctx.shadowBlur = 40;
          ctx.fill();
          ctx.restore();
        }
      }
    }
    ctx.fillStyle = color;
    ctx.fillRect(-(whites * kw) / 2, y0 - 5, whites * kw, 5);
  },
  Card(ctx, { audio, edit, art, color, s, done, kick, t }) {
    ctx.scale(s, s);
    const w = 760;
    const h = 1120;
    const x = -w / 2;
    const y = -h / 2;
    const a = w - 80;
    ctx.shadowColor = '#000';
    ctx.shadowBlur = 80;
    ctx.shadowOffsetY = 30;
    ctx.fillStyle = '#1b1f19';
    box(ctx, x, y, w, h, 44);
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.save();
    box(ctx, x + 40, y + 40, a, a, 26);
    ctx.clip();
    ctx.translate(0, y + 40 + a / 2);
    if (art) {
      const z = 1 + kick * 0.03;
      ctx.scale(z, z);
      cover(ctx, art, -a / 2, -a / 2, a, a);
    } else {
      ctx.fillStyle = color;
      ctx.fillRect(-a / 2, -a / 2, a, a);
      ctx.strokeStyle = '#10130f';
      ctx.lineWidth = 7;
      const n = 96;
      const f = audio.full;
      let top = 1e-6;
      for (const q of f) if (q > top) top = q;
      for (let i = 0; i < n; i++) {
        const g = (i / n) * Math.PI * 2 + t * 0.12;
        const l = 110 + (f[Math.floor((i / n) * f.length)] / top) * 200 + kick * 14;
        ctx.beginPath();
        ctx.moveTo(Math.cos(g) * 84, Math.sin(g) * 84);
        ctx.lineTo(Math.cos(g) * l, Math.sin(g) * l);
        ctx.stroke();
      }
    }
    ctx.restore();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#edf0e6';
    fitText(ctx, edit.title || 'Untitled', x + 44, y + 800, w - 88, 58, 750);
    ctx.fillStyle = '#9ba394';
    fitText(ctx, facts(edit), x + 44, y + 868, w - 88, 32, 500);
    const n = 76;
    const gap = (w - 88) / n;
    const f = audio.full;
    const per = f.length / (audio.samples.length / audio.rate);
    const level: number[] = [];
    for (let i = 0; i < n; i++) {
      const from = Math.floor((edit.start + (i / n) * (edit.end - edit.start)) * per);
      const to = Math.max(from + 1, Math.floor((edit.start + ((i + 1) / n) * (edit.end - edit.start)) * per));
      let m = 0;
      for (let k = from; k < to; k++) m = Math.max(m, f[k] || 0);
      level.push(m);
    }
    const top = Math.max(1e-6, ...level);
    for (let i = 0; i < n; i++) {
      const q = 5 + (level[i] / top) * 52;
      ctx.fillStyle = i / n < done ? color : '#454c3e';
      box(ctx, x + 44 + i * gap, y + 978 - q, gap * 0.6, q * 2, 3);
      ctx.fill();
    }
    const all = (edit.end - edit.start) / edit.speed;
    ctx.fillStyle = '#9ba394';
    ctx.font = '500 26px "Segoe UI", system-ui, sans-serif';
    ctx.fillText(fmtClock(done * all), x + 44, y + 1068);
    ctx.textAlign = 'right';
    ctx.fillText(fmtClock(all), -x - 44, y + 1068);
  },
};

export function visualizer(
  ctx: Ctx2D,
  audio: ClipAudio,
  t: number,
  edit: EditState,
  art: ImageBitmap | null,
): void {
  const W = ctx.canvas.width;
  const H = ctx.canvas.height;
  const v = bands(audio.samples, audio.rate, t);
  const kick = kickAt(audio, t);
  const color = edit.accent;
  ctx.fillStyle = '#0b0e09';
  ctx.fillRect(0, 0, W, H);
  if (art) {
    const { small, sctx } = getSmall();
    small.width = W / 6;
    small.height = H / 6;
    filtered(sctx, 'blur(14px) brightness(0.45)', () => cover(sctx, art, -20, -20, small.width + 40, small.height + 40));
    ctx.drawImage(small, 0, 0, W, H);
  }
  const g = ctx.createRadialGradient(W / 2, H / 2, 0, W / 2, H / 2, 900);
  g.addColorStop(0, color);
  g.addColorStop(1, 'transparent');
  ctx.save();
  ctx.globalAlpha = 0.06 + kick * 0.22;
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  ctx.restore();
  const wave = (width: number, height: number, points: number, step: number) => {
    const s0 = Math.round(t * audio.rate) - (points * step) / 2;
    ctx.beginPath();
    for (let i = 0; i <= points; i++) {
      const x = (i / points - 0.5) * width;
      const y = (audio.samples[s0 + i * step] || 0) * height;
      if (i) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
    }
    ctx.stroke();
  };
  const titled = edit.title && edit.viz !== 'Card';
  const room = titled ? Math.min(H * 0.17, 230) : 0;
  const s = Math.min(1, W / 1080, (H - room) / 1240);
  const done = Math.min(1, Math.max(0, (t - edit.start) / (edit.end - edit.start)));
  ctx.save();
  ctx.translate(W / 2, (H - room) / 2);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  (drawMap[edit.viz] || drawMap.Ring)(ctx, { audio, v, kick, t, art, color, edit, wave, W, H: H - room, s, done });
  ctx.restore();
  if (!titled) return;
  ctx.save();
  const u = Math.min(1, H / 1500);
  const y = H - Math.min(H * 0.17, 330);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.shadowColor = '#000';
  ctx.shadowBlur = 24;
  ctx.fillStyle = '#fff';
  fitText(ctx, edit.title, W / 2, y, W * 0.86, 72 * u, 750);
  ctx.fillStyle = 'rgba(255,255,255,.72)';
  fitText(ctx, facts(edit), W / 2, y + 70 * u, W * 0.86, 36 * u, 500);
  ctx.restore();
}
