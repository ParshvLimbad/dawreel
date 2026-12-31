// One drawing routine for both the preview and the export, so what you see is what you get.
import { filtered } from './filter';
import { beatPulseAt, kickAt } from './sound';
import { lineAt } from './follow';
import { activeSegments, sourceToOutTime, totalSourceLength } from './timeline';
import { bands, spectrumData, SPEC_HOP, visualizer, BARS } from './visuals';
import type {
  BeatMoveKey,
  ClipAudio,
  EditState,
  FontKey,
  FormatKey,
  ImageAdjust,
  LookKey,
  RectBox,
  ResolvedTextDefaults,
  StripMeta,
  TextLayer,
  TextMoveKey,
  TextStyleKey,
  TextWrapKey,
  WaveOptions,
} from '../types/project';

type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export const FORMATS: Record<FormatKey, [number, number]> = {
  '9:16': [1080, 1920],
  '4:5': [1080, 1350],
  '1:1': [1080, 1080],
  '16:9': [1920, 1080],
};
export const LOOKS: readonly LookKey[] = [
  'None',
  'Film',
  'Mono',
  'VHS',
  'CRT',
  'Leak',
  'Dream',
  'Neon',
  'Pixel',
  'Glitch',
  'Poster',
  'Dither',
  'ASCII',
  'Blueprint',
  'Thermal',
  'Duotone',
  'Halftone',
  'Kaleido',
  'Slice',
  'Sketch',
];
export const STYLES: readonly TextStyleKey[] = ['Outline', 'Plain', 'Dark box', 'Light box'];
export const MOVES: readonly TextMoveKey[] = [
  'None',
  'Pop',
  'Fade',
  'Slide',
  'Type',
  'Slide down',
  'Slide left',
  'Slide right',
  'Bounce',
  'Zoom',
  'Blur',
  'Swing',
  'Rise',
];
export const BEAT_MOVES: readonly BeatMoveKey[] = ['None', 'Zoom', 'Pulse', 'Shake', 'Flash'];
export const FONTS: readonly FontKey[] = ['DM Sans', 'Segoe UI', 'Impact', 'Georgia', 'Consolas'];
export const WRAPS: ReadonlyArray<readonly [TextWrapKey, string]> = [
  ['normal', 'Wrap'],
  ['balance', 'Balance'],
  ['nowrap', 'No wrap'],
];
export const WEIGHTS: ReadonlyArray<readonly [number, string]> = [
  [400, 'Regular'],
  [600, 'Medium'],
  [700, 'Bold'],
  [800, 'Extra bold'],
];

let W = 1080;
let H = 1920;

interface Scratch {
  tmp: OffscreenCanvas;
  tctx: OffscreenCanvasRenderingContext2D;
  hi: OffscreenCanvas;
  hctx: OffscreenCanvasRenderingContext2D;
  small: OffscreenCanvas;
  sctx: OffscreenCanvasRenderingContext2D;
  chan: OffscreenCanvasRenderingContext2D;
  tiles: OffscreenCanvas[];
  lines: OffscreenCanvas;
}

let scratch: Scratch | null = null;

function rand(seed: number) {
  let s = seed;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

function getScratch(): Scratch {
  if (scratch) return scratch;
  const make = (w: number, h: number) => new OffscreenCanvas(w, h);
  const tmp = make(W, H);
  const hi = make(Math.round(W / 2), Math.round(H / 2));
  const small = make(W / 6, H / 6);
  const chan = make(W, H).getContext('2d')!;
  const tiles: OffscreenCanvas[] = [];
  for (let n = 0; n < 6; n++) {
    const r = rand(n + 7);
    const c = make(256, 256);
    const x = c.getContext('2d')!;
    const img = x.createImageData(256, 256);
    for (let i = 0; i < img.data.length; i += 4) {
      const v = r() * 255;
      img.data[i] = v;
      img.data[i + 1] = v;
      img.data[i + 2] = v;
      img.data[i + 3] = 255;
    }
    x.putImageData(img, 0, 0);
    tiles.push(c);
  }
  const lines = make(4, 6);
  const lx = lines.getContext('2d')!;
  lx.fillStyle = '#000';
  lx.fillRect(0, 3, 4, 3);
  scratch = {
    tmp,
    tctx: tmp.getContext('2d')!,
    hi,
    hctx: hi.getContext('2d')!,
    small,
    sctx: small.getContext('2d')!,
    chan,
    tiles,
    lines,
  };
  return scratch;
}

function resize(w: number, h: number): Scratch {
  const sc = getScratch();
  W = w;
  H = h;
  for (const [c, k] of [[sc.tmp, 1], [sc.chan.canvas, 1], [sc.hi, 2], [sc.small, 6]] as const) {
    const tw = Math.max(1, Math.round(w / k));
    const th = Math.max(1, Math.round(h / k));
    if (c.width !== tw || c.height !== th) {
      c.width = tw;
      c.height = th;
    }
  }
  return sc;
}

function noise(ctx: Ctx2D, sc: Scratch, t: number, alpha: number) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.globalCompositeOperation = 'overlay';
  ctx.scale(2, 2);
  ctx.fillStyle = ctx.createPattern(sc.tiles[Math.floor(t * 15) % sc.tiles.length], 'repeat')!;
  ctx.fillRect(0, 0, W / 2, H / 2);
  ctx.restore();
}

function scanlines(ctx: Ctx2D, sc: Scratch, alpha: number) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = ctx.createPattern(sc.lines, 'repeat')!;
  ctx.fillRect(0, 0, W, H);
  ctx.restore();
}

function vignette(ctx: Ctx2D, strength: number) {
  const g = ctx.createRadialGradient(W / 2, H / 2, Math.max(W, H) * 0.28, W / 2, H / 2, Math.max(W, H) * 0.62);
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(1, `rgba(0,0,0,${strength})`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
}

function refilter(ctx: Ctx2D, sc: Scratch, filter: string) {
  sc.tctx.drawImage(ctx.canvas, 0, 0);
  filtered(ctx, filter, () => ctx.drawImage(sc.tmp, 0, 0));
}

function split(ctx: Ctx2D, sc: Scratch, px: number) {
  sc.tctx.drawImage(ctx.canvas, 0, 0);
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, W, H);
  for (const [color, dx] of [['#f00', -px], ['#0f0', 0], ['#00f', px]] as const) {
    sc.chan.globalCompositeOperation = 'source-over';
    sc.chan.drawImage(sc.tmp, 0, 0);
    sc.chan.globalCompositeOperation = 'multiply';
    sc.chan.fillStyle = color;
    sc.chan.fillRect(0, 0, W, H);
    ctx.globalCompositeOperation = 'lighter';
    ctx.drawImage(sc.chan.canvas, dx, 0);
  }
  ctx.globalCompositeOperation = 'source-over';
}

function glow(ctx: Ctx2D, sc: Scratch, amount: number) {
  if (amount <= 0) return;
  filtered(sc.sctx, 'brightness(0.9) contrast(1.5) blur(6px)', () =>
    sc.sctx.drawImage(ctx.canvas, 0, 0, sc.small.width, sc.small.height),
  );
  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  ctx.globalAlpha = amount;
  ctx.drawImage(sc.small, 0, 0, W, H);
  ctx.restore();
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '').trim();
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const n = parseInt(full, 16);
  if (!Number.isFinite(n) || full.length !== 6) return [212, 249, 78];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgba(hex: string, alpha: number): string {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r},${g},${b},${alpha})`;
}

function shiftHex(hex: string, brighten: number): string {
  const [r, g, b] = hexToRgb(hex);
  const f = (c: number) =>
    Math.min(255, Math.max(0, Math.round(brighten >= 0 ? c + (255 - c) * brighten : c * (1 + brighten))));
  return `rgb(${f(r)},${f(g)},${f(b)})`;
}

const BAYER4 = [
  0, 8, 2, 10,
  12, 4, 14, 6,
  3, 11, 1, 9,
  15, 7, 13, 5,
];

const ASCII_RAMP = ' .,:;+*?%S#@';

function buildLuma(data: Uint8ClampedArray, w: number, h: number): Float32Array {
  const luma = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const p = i * 4;
    luma[i] = (0.2126 * data[p] + 0.7152 * data[p + 1] + 0.0722 * data[p + 2]) / 255;
  }
  return luma;
}

function sobelMag(luma: Float32Array, w: number, h: number, x: number, y: number): number {
  if (x <= 0 || y <= 0 || x >= w - 1 || y >= h - 1) return 0;
  const i = y * w + x;
  const gx =
    -luma[i - w - 1] + luma[i - w + 1] -
    2 * luma[i - 1] + 2 * luma[i + 1] -
    luma[i + w - 1] + luma[i + w + 1];
  const gy =
    -luma[i - w - 1] - 2 * luma[i - w] - luma[i - w + 1] +
    luma[i + w - 1] + 2 * luma[i + w] + luma[i + w + 1];
  return Math.hypot(gx, gy);
}

const IRONBOW_STOPS: ReadonlyArray<readonly [number, number, number, number]> = [
  [0.0, 6, 4, 28],
  [0.2, 58, 12, 163],
  [0.42, 181, 23, 158],
  [0.62, 245, 58, 92],
  [0.78, 255, 128, 14],
  [0.92, 255, 224, 52],
  [1.0, 255, 255, 240],
];

function sampleStops(stops: ReadonlyArray<readonly [number, number, number, number]>, x: number): [number, number, number] {
  const v = Math.min(1, Math.max(0, x));
  for (let i = 1; i < stops.length; i++) {
    const a = stops[i - 1];
    const b = stops[i];
    if (v <= b[0]) {
      const f = (v - a[0]) / Math.max(1e-5, b[0] - a[0]);
      return [
        Math.round(a[1] + (b[1] - a[1]) * f),
        Math.round(a[2] + (b[2] - a[2]) * f),
        Math.round(a[3] + (b[3] - a[3]) * f),
      ];
    }
  }
  const last = stops[stops.length - 1];
  return [last[1], last[2], last[3]];
}

const looks: Partial<Record<LookKey, (ctx: Ctx2D, sc: Scratch, t: number, kick: number, accent: string) => void>> = {
  Film(ctx, sc, t) {
    refilter(ctx, sc, 'contrast(1.08) saturate(0.85) sepia(0.22) brightness(1.03)');
    noise(ctx, sc, t, 0.22);
    vignette(ctx, 0.45);
  },
  Mono(ctx, sc, t) {
    refilter(ctx, sc, 'grayscale(1) contrast(1.2)');
    noise(ctx, sc, t, 0.12);
  },
  VHS(ctx, sc, t) {
    refilter(ctx, sc, 'saturate(1.35) contrast(0.95) brightness(1.05) blur(1px)');
    split(ctx, sc, 7);
    const y = ((t * 260) % (H + 300)) - 150;
    sc.tctx.drawImage(ctx.canvas, 0, 0);
    ctx.drawImage(sc.tmp, 0, Math.max(0, y), W, 60, 18, Math.max(0, y), W, 60);
    ctx.fillStyle = 'rgba(255,255,255,.07)';
    ctx.fillRect(0, y, W, 60);
    scanlines(ctx, sc, 0.14);
    noise(ctx, sc, t, 0.25);
  },
  CRT(ctx, sc, t) {
    refilter(ctx, sc, 'contrast(1.15) saturate(1.25) brightness(1.15)');
    split(ctx, sc, 3);
    scanlines(ctx, sc, 0.38);
    vignette(ctx, 0.75);
    ctx.fillStyle = `rgba(255,255,255,${0.02 + 0.02 * Math.sin(t * 50)})`;
    ctx.fillRect(0, 0, W, H);
  },
  Leak(ctx, _sc, t) {
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    for (const [cx, cy, r, c] of [
      [W * (0.05 + 0.15 * Math.sin(t * 0.7)), H * (0.25 + 0.1 * Math.cos(t * 0.5)), H * 0.42, '255,120,30'],
      [W * (1 + 0.12 * Math.cos(t * 0.6)), H * (0.75 + 0.12 * Math.sin(t * 0.4)), H * 0.36, '255,50,80'],
    ] as const) {
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
      g.addColorStop(0, `rgba(${c},.75)`);
      g.addColorStop(1, `rgba(${c},0)`);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
    }
    ctx.restore();
  },
  Dream(ctx, sc) {
    refilter(ctx, sc, 'saturate(1.2) brightness(1.05)');
    glow(ctx, sc, 0.75);
    ctx.fillStyle = 'rgba(255,170,210,.10)';
    ctx.fillRect(0, 0, W, H);
  },
  Neon(ctx, sc, t) {
    refilter(ctx, sc, `saturate(2.4) contrast(1.25) hue-rotate(${Math.sin(t * 0.8) * 40}deg)`);
    glow(ctx, sc, 0.5);
    vignette(ctx, 0.5);
  },
  Pixel(ctx, sc) {
    const w = W / 12;
    const h = H / 12;
    sc.tctx.drawImage(ctx.canvas, 0, 0, w, h);
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(sc.tmp, 0, 0, w, h, 0, 0, W, H);
    ctx.restore();
  },
  Glitch(ctx, sc, t, kick) {
    split(ctx, sc, 4 + Math.round(kick * 22));
    if (kick < 0.35) return;
    sc.tctx.drawImage(ctx.canvas, 0, 0);
    const r = rand(Math.floor(t * 20) + 3);
    r();
    for (let i = 0; i < 7; i++) {
      const y = r() * H;
      const h = 20 + r() * 110;
      ctx.drawImage(sc.tmp, 0, y, W, h, (r() - 0.5) * 220 * kick, y, W, h);
    }
  },
  // --- 10 Distinct Sharp Creative VFX (zero blur soup) ---
  Poster(ctx, sc, _t, _kick, accent) {
    // Crisp graphic silkscreen posterize (4 hard tonal bands + sharp black ink contours).
    const sw = sc.hi.width;
    const sh = sc.hi.height;
    sc.hctx.filter = 'none';
    sc.hctx.drawImage(ctx.canvas, 0, 0, sw, sh);
    const img = sc.hctx.getImageData(0, 0, sw, sh);
    const d = img.data;
    const luma = buildLuma(d, sw, sh);
    const [ar, ag, ab] = hexToRgb(accent);
    for (let y = 0; y < sh; y++) {
      for (let x = 0; x < sw; x++) {
        const i = y * sw + x;
        const p = i * 4;
        const edge = sobelMag(luma, sw, sh, x, y);
        if (edge > 0.42) {
          d[p] = 10;
          d[p + 1] = 12;
          d[p + 2] = 14;
          continue;
        }
        const l = luma[i];
        if (l < 0.22) {
          d[p] = 14;
          d[p + 1] = 16;
          d[p + 2] = 28;
        } else if (l < 0.46) {
          d[p] = Math.min(255, Math.round(d[p] * 0.45 + 18));
          d[p + 1] = Math.min(255, Math.round(d[p + 1] * 0.45 + 42));
          d[p + 2] = Math.min(255, Math.round(d[p + 2] * 0.55 + 78));
        } else if (l < 0.72) {
          d[p] = Math.round(Math.min(255, d[p] * 1.1 + ar * 0.28));
          d[p + 1] = Math.round(Math.min(255, d[p + 1] * 1.05 + ag * 0.28));
          d[p + 2] = Math.round(Math.min(255, d[p + 2] * 1.05 + ab * 0.28));
        } else {
          d[p] = 248;
          d[p + 1] = 244;
          d[p + 2] = 228;
        }
      }
    }
    sc.hctx.putImageData(img, 0, 0);
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(sc.hi, 0, 0, W, H);
    ctx.restore();
  },
  Dither(ctx, sc, _t, _kick, accent) {
    // Razor-sharp Bayer 4x4 ordered pixel dithering (retro Mac / brutalist 2-color ink).
    const px = Math.max(3, Math.round(Math.min(W, H) / 260));
    const sw = Math.max(1, Math.round(W / px));
    const sh = Math.max(1, Math.round(H / px));
    sc.hctx.filter = 'none';
    sc.hctx.clearRect(0, 0, sc.hi.width, sc.hi.height);
    const dw = Math.min(sw, sc.hi.width);
    const dh = Math.min(sh, sc.hi.height);
    sc.hctx.drawImage(ctx.canvas, 0, 0, dw, dh);
    const img = sc.hctx.getImageData(0, 0, dw, dh);
    const d = img.data;
    const [ar, ag, ab] = hexToRgb(accent);
    for (let y = 0; y < dh; y++) {
      const row = (y & 3) * 4;
      for (let x = 0; x < dw; x++) {
        const p = (y * dw + x) * 4;
        const l = (0.2126 * d[p] + 0.7152 * d[p + 1] + 0.0722 * d[p + 2]) / 255;
        const bayer = (BAYER4[row + (x & 3)] + 0.5) / 16;
        // 3-tone crisp dither: ink dark -> accent mid -> paper bright.
        if (l + (bayer - 0.5) * 0.42 < 0.34) {
          d[p] = 10;
          d[p + 1] = 12;
          d[p + 2] = 12;
        } else if (l + (bayer - 0.5) * 0.42 < 0.72) {
          d[p] = ar;
          d[p + 1] = ag;
          d[p + 2] = ab;
        } else {
          d[p] = 245;
          d[p + 1] = 247;
          d[p + 2] = 240;
        }
      }
    }
    sc.hctx.putImageData(img, 0, 0);
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(sc.hi, 0, 0, dw, dh, 0, 0, W, H);
    ctx.restore();
  },
  ASCII(ctx, sc) {
    // Crisp real monospace glyph matrix rendered in the clip's own colors on pure black.
    const cell = Math.max(12, Math.round(Math.min(W, H) / 68));
    const cols = Math.max(1, Math.floor(W / cell));
    const rows = Math.max(1, Math.floor(H / (cell * 1.15)));
    const sw = Math.min(cols, sc.small.width);
    const sh = Math.min(rows, sc.small.height);
    sc.sctx.filter = 'none';
    sc.sctx.drawImage(ctx.canvas, 0, 0, sw, sh);
    const d = sc.sctx.getImageData(0, 0, sw, sh).data;

    ctx.fillStyle = '#070809';
    ctx.fillRect(0, 0, W, H);
    const stepX = W / sw;
    const stepY = H / sh;
    ctx.save();
    ctx.font = `700 ${Math.round(cell * 1.12)}px "Consolas", monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let y = 0; y < sh; y++) {
      const py = (y + 0.5) * stepY;
      for (let x = 0; x < sw; x++) {
        const p = (y * sw + x) * 4;
        const r = d[p];
        const g = d[p + 1];
        const b = d[p + 2];
        const l = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
        if (l < 0.08) continue;
        const ch = ASCII_RAMP[Math.min(ASCII_RAMP.length - 1, Math.floor(l * ASCII_RAMP.length))];
        if (ch === ' ') continue;
        ctx.fillStyle = `rgb(${Math.min(255, Math.round(r * 1.25 + 24))},${Math.min(255, Math.round(g * 1.25 + 24))},${Math.min(255, Math.round(b * 1.25 + 24))})`;
        ctx.fillText(ch, (x + 0.5) * stepX, py);
      }
    }
    ctx.restore();
  },
  Blueprint(ctx, sc) {
    // Crisp technical cyanotype CAD schematic with razor-sharp drafting grid & Sobel lines.
    const sw = sc.hi.width;
    const sh = sc.hi.height;
    sc.hctx.filter = 'none';
    sc.hctx.drawImage(ctx.canvas, 0, 0, sw, sh);
    const img = sc.hctx.getImageData(0, 0, sw, sh);
    const d = img.data;
    const luma = buildLuma(d, sw, sh);
    for (let y = 0; y < sh; y++) {
      for (let x = 0; x < sw; x++) {
        const i = y * sw + x;
        const p = i * 4;
        const edge = Math.min(1, sobelMag(luma, sw, sh, x, y) * 2.1);
        const l = luma[i];
        // Prussian blueprint base shaded subtly by source luminance.
        let r = 8 + l * 18;
        let g = 42 + l * 46;
        let b = 98 + l * 64;
        if (edge > 0.22) {
          const k = Math.min(1, (edge - 0.18) * 1.45);
          r = r + (232 - r) * k;
          g = g + (246 - g) * k;
          b = b + (255 - b) * k;
        }
        d[p] = Math.round(r);
        d[p + 1] = Math.round(g);
        d[p + 2] = Math.round(b);
      }
    }
    sc.hctx.putImageData(img, 0, 0);
    ctx.drawImage(sc.hi, 0, 0, W, H);
    // Razor-sharp vector drafting grid + registration border + crosshairs.
    ctx.save();
    const minor = Math.max(24, Math.round(Math.min(W, H) / 24));
    ctx.strokeStyle = 'rgba(180, 224, 255, 0.14)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = minor; x < W; x += minor) {
      ctx.moveTo(x + 0.5, 0);
      ctx.lineTo(x + 0.5, H);
    }
    for (let y = minor; y < H; y += minor) {
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(W, y + 0.5);
    }
    ctx.stroke();
    ctx.strokeStyle = 'rgba(210, 240, 255, 0.28)';
    ctx.beginPath();
    for (let x = minor * 4; x < W; x += minor * 4) {
      ctx.moveTo(x + 0.5, 0);
      ctx.lineTo(x + 0.5, H);
    }
    for (let y = minor * 4; y < H; y += minor * 4) {
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(W, y + 0.5);
    }
    ctx.stroke();
    // Crisp technical border frame.
    const pad = 28;
    ctx.strokeStyle = 'rgba(225, 245, 255, 0.55)';
    ctx.lineWidth = 2;
    ctx.strokeRect(pad, pad, W - pad * 2, H - pad * 2);
    ctx.restore();
  },
  Thermal(ctx, sc) {
    // Crisp FLIR infrared heatmap at half-res (zero blur) + sharp targeting reticle.
    const sw = sc.hi.width;
    const sh = sc.hi.height;
    sc.hctx.filter = 'none';
    sc.hctx.drawImage(ctx.canvas, 0, 0, sw, sh);
    const img = sc.hctx.getImageData(0, 0, sw, sh);
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      const l = (0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) / 255;
      const mapped = Math.min(1, Math.max(0, (l - 0.04) * 1.18));
      const [r, g, b] = sampleStops(IRONBOW_STOPS, mapped);
      d[i] = r;
      d[i + 1] = g;
      d[i + 2] = b;
    }
    sc.hctx.putImageData(img, 0, 0);
    ctx.drawImage(sc.hi, 0, 0, W, H);
    // Razor-sharp minimal IR crosshair + corner brackets.
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.78)';
    ctx.lineWidth = 2;
    const cx = Math.round(W / 2) + 0.5;
    const cy = Math.round(H / 2) + 0.5;
    ctx.beginPath();
    ctx.moveTo(cx - 26, cy);
    ctx.lineTo(cx - 8, cy);
    ctx.moveTo(cx + 8, cy);
    ctx.lineTo(cx + 26, cy);
    ctx.moveTo(cx, cy - 26);
    ctx.lineTo(cx, cy - 8);
    ctx.moveTo(cx, cy + 8);
    ctx.lineTo(cx, cy + 26);
    const m = 42;
    const L = 34;
    ctx.moveTo(m, m + L); ctx.lineTo(m, m); ctx.lineTo(m + L, m);
    ctx.moveTo(W - m - L, m); ctx.lineTo(W - m, m); ctx.lineTo(W - m, m + L);
    ctx.moveTo(m, H - m - L); ctx.lineTo(m, H - m); ctx.lineTo(m + L, H - m);
    ctx.moveTo(W - m - L, H - m); ctx.lineTo(W - m, H - m); ctx.lineTo(W - m, H - m - L);
    ctx.stroke();
    ctx.restore();
  },
  Duotone(ctx, sc, t, _kick, accent) {
    // Crisp high-res editorial duotone using the project's accent color (zero blur).
    const sw = sc.hi.width;
    const sh = sc.hi.height;
    sc.hctx.filter = 'none';
    sc.hctx.drawImage(ctx.canvas, 0, 0, sw, sh);
    const img = sc.hctx.getImageData(0, 0, sw, sh);
    const d = img.data;
    const [hr, hg, hb] = hexToRgb(accent);
    const stops: ReadonlyArray<readonly [number, number, number, number]> = [
      [0, 12, 14, 34],
      [0.45, Math.round(hr * 0.35 + 42), Math.round(hg * 0.16 + 18), Math.round(hb * 0.42 + 86)],
      [0.85, hr, hg, hb],
      [1, 250, 252, 240],
    ];
    for (let i = 0; i < d.length; i += 4) {
      const raw = (0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) / 255;
      const s = raw * raw * (3 - 2 * raw);
      const [r, g, b] = sampleStops(stops, s);
      d[i] = r;
      d[i + 1] = g;
      d[i + 2] = b;
    }
    sc.hctx.putImageData(img, 0, 0);
    ctx.drawImage(sc.hi, 0, 0, W, H);
    noise(ctx, sc, t, 0.12);
  },
  Halftone(ctx, sc) {
    // Razor-sharp staggered circular dot-matrix screenprint.
    const cell = Math.max(10, Math.round(Math.min(W, H) / 76));
    const cols = Math.ceil(W / cell);
    const rows = Math.ceil(H / cell);
    const sw = Math.min(cols, sc.small.width);
    const sh = Math.min(rows, sc.small.height);
    sc.sctx.filter = 'none';
    sc.sctx.drawImage(ctx.canvas, 0, 0, sw, sh);
    const data = sc.sctx.getImageData(0, 0, sw, sh).data;

    ctx.fillStyle = '#0c0d10';
    ctx.fillRect(0, 0, W, H);
    const maxR = cell * 0.56;
    for (let y = 0; y < sh; y++) {
      const py = (y + 0.5) * (H / sh);
      const shift = y % 2 === 0 ? 0 : (W / sw) * 0.25;
      for (let x = 0; x < sw; x++) {
        const idx = (y * sw + x) * 4;
        const r = data[idx];
        const g = data[idx + 1];
        const b = data[idx + 2];
        const luma = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
        if (luma < 0.06) continue;
        const rad = maxR * Math.sqrt(luma);
        const px = (x + 0.5) * (W / sw) + shift;
        ctx.fillStyle = `rgb(${Math.min(255, Math.round(r * 1.18))},${Math.min(255, Math.round(g * 1.18))},${Math.min(255, Math.round(b * 1.18))})`;
        ctx.beginPath();
        ctx.arc(px, py, rad, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
  Kaleido(ctx, sc, t, kick) {
    // Crisp geometric 6-wedge mirror kaleidoscope (zero blur, breathes cleanly with beat).
    sc.tctx.drawImage(ctx.canvas, 0, 0);
    const slices = 6;
    const step = (Math.PI * 2) / slices;
    const radius = Math.hypot(W, H) * 0.55;
    const cx = W / 2;
    const cy = H / 2;
    const spin = t * 0.22;
    const zoom = 1.04 + kick * 0.08;
    ctx.fillStyle = '#050608';
    ctx.fillRect(0, 0, W, H);
    for (let i = 0; i < slices; i++) {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(i * step + spin);
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(Math.cos(-step / 2 - 0.01) * radius, Math.sin(-step / 2 - 0.01) * radius);
      ctx.lineTo(Math.cos(step / 2 + 0.01) * radius, Math.sin(step / 2 + 0.01) * radius);
      ctx.closePath();
      ctx.clip();
      if (i % 2 === 1) ctx.scale(1, -1);
      ctx.scale(zoom, zoom);
      ctx.drawImage(sc.tmp, -cx, -cy, W, H);
      ctx.restore();
    }
  },
  Slice(ctx, sc, t, kick, accent) {
    // Kinetic brutalist horizontal slit-scan bands + sharp accent ribbon dividers.
    sc.tctx.drawImage(ctx.canvas, 0, 0);
    const bandsCount = 14;
    const bh = H / bandsCount;
    const seed = Math.floor(t * 8);
    const r = rand(seed + 19);
    const amp = 10 + kick * 95;
    for (let i = 0; i < bandsCount; i++) {
      const y = Math.floor(i * bh);
      const h = Math.ceil((i + 1) * bh) - y;
      const roll = r();
      const active = roll > 0.58 || (kick > 0.35 && i % 3 === 0);
      const dx = active ? Math.round((r() - 0.5) * 2 * amp) : 0;
      if (dx !== 0) {
        // Seamless wrap-around horizontal slice so edges never go black.
        const sx = ((dx % W) + W) % W;
        ctx.drawImage(sc.tmp, 0, y, W, h, sx - W, y, W, h);
        ctx.drawImage(sc.tmp, 0, y, W, h, sx, y, W, h);
        if (roll > 0.84) {
          ctx.save();
          ctx.globalCompositeOperation = 'difference';
          ctx.fillStyle = accent;
          ctx.fillRect(0, y, W, h);
          ctx.restore();
        }
        ctx.fillStyle = 'rgba(255,255,255,0.26)';
        ctx.fillRect(0, y, W, 1);
      } else {
        ctx.drawImage(sc.tmp, 0, y, W, h, 0, y, W, h);
      }
    }
  },
  Sketch(ctx, sc) {
    // Crisp graphite ink contour drawing + diagonal cross-hatching on warm cream paper.
    const sw = sc.hi.width;
    const sh = sc.hi.height;
    sc.hctx.filter = 'none';
    sc.hctx.drawImage(ctx.canvas, 0, 0, sw, sh);
    const img = sc.hctx.getImageData(0, 0, sw, sh);
    const d = img.data;
    const luma = buildLuma(d, sw, sh);
    for (let y = 0; y < sh; y++) {
      for (let x = 0; x < sw; x++) {
        const i = y * sw + x;
        const p = i * 4;
        const edge = sobelMag(luma, sw, sh, x, y);
        const l = luma[i];
        let ink = 0;
        if (edge > 0.28) {
          ink = Math.min(1, (edge - 0.22) * 2.4);
        } else if (l < 0.24 && ((x + y) % 5 === 0 || (x - y + 4096) % 5 === 0)) {
          ink = 0.88;
        } else if (l < 0.44 && (x + y) % 6 === 0) {
          ink = 0.56;
        } else if (l < 0.64 && (x + y) % 9 === 0) {
          ink = 0.3;
        }
        // Warm drafting paper (#f4efe4) -> deep charcoal graphite (#18181a).
        d[p] = Math.round(244 - ink * 220);
        d[p + 1] = Math.round(239 - ink * 215);
        d[p + 2] = Math.round(228 - ink * 202);
      }
    }
    sc.hctx.putImageData(img, 0, 0);
    ctx.drawImage(sc.hi, 0, 0, W, H);
  },
};

export function textDefaults(item: TextLayer): ResolvedTextDefaults {
  return {
    x: item.x ?? 0.5,
    y: item.y ?? 0.18,
    align: item.align || 'center',
    wrap: item.wrap || 'normal',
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
    shadow: Boolean(item.shadow),
    shadowColor: item.shadowColor || '#000000',
    shadowBlur: item.shadowBlur ?? 16,
    shadowX: item.shadowX ?? 0,
    shadowY: item.shadowY ?? 6,
  };
}

function greedyWrap(ctx: Ctx2D, words: string[], max: number): string[] {
  const out: string[] = [];
  let line = '';
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (line && ctx.measureText(next).width > max) {
      out.push(line);
      line = word;
    } else {
      line = next;
    }
  }
  if (line) out.push(line);
  return out;
}

export function wrapText(
  ctx: Ctx2D,
  text: string,
  max: number,
  mode: TextWrapKey = 'normal',
): string[] {
  const out: string[] = [];
  for (const para of String(text).replace(/\r\n/g, '\n').split('\n')) {
    const trimmed = para.trim();
    if (!trimmed) {
      out.push('');
      continue;
    }
    if (mode === 'nowrap') {
      out.push(trimmed);
      continue;
    }
    const words = trimmed.split(/\s+/);
    const greedy = greedyWrap(ctx, words, max);
    if (mode !== 'balance' || greedy.length <= 1) {
      out.push(...greedy);
      continue;
    }
    // Binary-search the tightest width that still fits in the same number of lines.
    const targetLines = greedy.length;
    let lo = 1;
    let hi = max;
    let best = greedy;
    for (let iter = 0; iter < 12; iter++) {
      const mid = (lo + hi) / 2;
      const attempt = greedyWrap(ctx, words, mid);
      if (attempt.length <= targetLines) {
        best = attempt;
        hi = mid;
      } else {
        lo = mid;
      }
    }
    out.push(...best);
  }
  return out;
}

export interface MeasuredTextBox extends RectBox {
  d: ResolvedTextDefaults;
  fontSpec: string;
  rows: string[];
  lh: number;
  widest: number;
  padX: number;
  padY: number;
  ax: number;
  ay: number;
}

export function measureTextBox(ctx: Ctx2D, item: TextLayer, w = W, h = H): MeasuredTextBox {
  const d = textDefaults(item);
  const raw = String(item.text ?? '');
  const text = raw.trim() ? raw : ' ';
  const fontSpec = `${d.weight} ${d.size}px "${d.font}", system-ui, sans-serif`;
  ctx.save();
  ctx.font = fontSpec;
  const maxPx = Math.max(d.size, w * d.maxW);
  const rows = wrapText(ctx, text, maxPx, d.wrap);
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
    d,
    fontSpec,
    rows,
    lh,
    widest,
    padX,
    padY,
    ax,
    ay,
    left,
    top,
    right: left + boxW,
    bottom: top + boxH,
    cx: left + boxW / 2,
    cy: ay,
    w: boxW,
    h: boxH,
  };
}

export const DEFAULT_ADJUST: ImageAdjust = {
  brightness: 1,
  contrast: 1,
  saturation: 1,
  warmth: 0,
  fade: 0,
  vignette: 0,
};

function applyAdjust(ctx: Ctx2D, sc: Scratch, adjust?: Partial<ImageAdjust>) {
  if (!adjust) return;
  const a: ImageAdjust = { ...DEFAULT_ADJUST, ...adjust };
  const filters: string[] = [];
  if (Math.abs(a.brightness - 1) > 0.005) filters.push(`brightness(${a.brightness.toFixed(3)})`);
  if (Math.abs(a.contrast - 1) > 0.005) filters.push(`contrast(${a.contrast.toFixed(3)})`);
  if (Math.abs(a.saturation - 1) > 0.005) filters.push(`saturate(${a.saturation.toFixed(3)})`);
  if (a.warmth > 0.005) filters.push(`sepia(${(a.warmth * 0.45).toFixed(3)}) saturate(${(1 + a.warmth * 0.25).toFixed(3)})`);
  else if (a.warmth < -0.005) filters.push(`hue-rotate(${(a.warmth * 26).toFixed(1)}deg) saturate(${(1 + Math.abs(a.warmth) * 0.12).toFixed(3)})`);
  if (filters.length > 0) {
    refilter(ctx, sc, filters.join(' '));
  }
  if (a.fade > 0.005) {
    ctx.save();
    ctx.fillStyle = `rgba(22, 24, 20, ${(a.fade * 0.45).toFixed(3)})`;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }
  if (a.vignette > 0.005) {
    vignette(ctx, a.vignette);
  }
}

export function activeBeatMoves(edit: Pick<EditState, 'move' | 'moves'>): BeatMoveKey[] {
  if (Array.isArray(edit.moves)) {
    return edit.moves.filter((m) => m !== 'None');
  }
  return edit.move && edit.move !== 'None' ? [edit.move] : [];
}

export function brandBox(
  ctx: Ctx2D,
  name: string,
  w = W,
  h = H,
  font = 'DM Sans',
  size = 40,
  pos: 'top' | 'bottom' = 'top',
): RectBox | null {
  if (!name) return null;
  ctx.save();
  ctx.font = `700 ${size}px "${font}", system-ui, sans-serif`;
  const tw = ctx.measureText(name).width;
  ctx.restore();
  const bh = Math.round(size * 1.2);
  const cx = w / 2;
  const cy = pos === 'bottom' ? h * 0.915 : h * 0.075;
  return { left: cx - tw / 2, right: cx + tw / 2, top: cy - bh / 2, bottom: cy + bh / 2, cx, cy, w: tw, h: bh };
}

export function drawText(ctx: Ctx2D, item: TextLayer, age = 9): void {
  if (!String(item.text ?? '').trim()) return;
  const m = measureTextBox(ctx, item, W, H);
  const { d, rows, lh, ax, ay, cx, cy } = m;
  ctx.save();
  const dur = d.move === 'Bounce' || d.move === 'Swing' ? 0.52 : d.move === 'Blur' ? 0.42 : 0.34;
  const p = Math.min(1, Math.max(0, age / dur));
  const easeOut = 1 - (1 - p) ** 3;
  ctx.globalAlpha = d.opacity;
  if (d.move === 'Fade') ctx.globalAlpha *= p;
  if (d.move === 'Slide') {
    ctx.globalAlpha *= p;
    ctx.translate(0, (1 - easeOut) * 140);
  }
  if (d.move === 'Slide down') {
    ctx.globalAlpha *= p;
    ctx.translate(0, -(1 - easeOut) * 140);
  }
  if (d.move === 'Slide left') {
    ctx.globalAlpha *= p;
    ctx.translate((1 - easeOut) * 200, 0);
  }
  if (d.move === 'Slide right') {
    ctx.globalAlpha *= p;
    ctx.translate(-(1 - easeOut) * 200, 0);
  }
  if (d.move === 'Rise') {
    ctx.globalAlpha *= Math.min(1, p * 1.4);
    ctx.translate(0, (1 - easeOut) * 64);
    const k = 0.94 + 0.06 * easeOut;
    ctx.translate(cx, cy);
    ctx.scale(k, k);
    ctx.translate(-cx, -cy);
  }
  if (d.move === 'Blur') {
    ctx.globalAlpha *= Math.min(1, p * 1.25);
    if (p < 1) {
      const px = ((1 - easeOut) * 18).toFixed(1);
      ctx.filter = `blur(${px}px)`; // Safari's engine has no filter here: on a Mac the text only fades in
    }
  }
  if (d.rotate) {
    ctx.translate(cx, cy);
    ctx.rotate((d.rotate * Math.PI) / 180);
    ctx.translate(-cx, -cy);
  }
  if (d.move === 'Pop') {
    const k = p < 1 ? easeOut * (1 + 0.25 * Math.sin(p * Math.PI)) : 1;
    ctx.translate(cx, cy);
    ctx.scale(k, k);
    ctx.translate(-cx, -cy);
  }
  if (d.move === 'Zoom') {
    ctx.globalAlpha *= Math.min(1, p * 1.6);
    const k = p < 1 ? 1.65 - 0.65 * easeOut : 1;
    ctx.translate(cx, cy);
    ctx.scale(k, k);
    ctx.translate(-cx, -cy);
  }
  if (d.move === 'Bounce') {
    // Classic 3-bounce drop curve.
    let yOff = 0;
    if (p < 1) {
      if (p < 0.36) yOff = -(1 - (p / 0.36) ** 2) * 160;
      else if (p < 0.68) {
        const q = (p - 0.36) / 0.32;
        yOff = -Math.sin(q * Math.PI) * 52;
      } else {
        const q = (p - 0.68) / 0.32;
        yOff = -Math.sin(q * Math.PI) * 16;
      }
      ctx.globalAlpha *= Math.min(1, p * 3.5);
    }
    ctx.translate(0, yOff);
  }
  if (d.move === 'Swing') {
    const decay = Math.exp(-4.5 * p);
    const deg = p < 1 ? -16 * decay * Math.cos(p * Math.PI * 3.5) : 0;
    const k = p < 1 ? 0.85 + 0.15 * easeOut : 1;
    ctx.globalAlpha *= Math.min(1, p * 2.5);
    ctx.translate(cx, cy);
    ctx.rotate((deg * Math.PI) / 180);
    ctx.scale(k, k);
    ctx.translate(-cx, -cy);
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
    if (d.shadow) {
      ctx.shadowColor = d.shadowColor;
      ctx.shadowBlur = d.shadowBlur;
      ctx.shadowOffsetX = d.shadowX;
      ctx.shadowOffsetY = d.shadowY;
    } else {
      ctx.shadowColor = 'transparent';
      ctx.shadowBlur = 0;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 0;
    }
    if (isBox) {
      ctx.fillStyle = d.boxColor || (d.style === 'Dark box' ? 'rgba(12,14,10,.88)' : '#fff');
      ctx.beginPath();
      ctx.roundRect(rx - d.pad, y - lh / 2 - 1, w + d.pad * 2, lh + 2, d.boxRadius);
      ctx.fill();
      if (d.shadow) {
        ctx.shadowColor = 'transparent';
        ctx.shadowBlur = 0;
        ctx.shadowOffsetX = 0;
        ctx.shadowOffsetY = 0;
      }
    } else if (d.style === 'Outline') {
      ctx.strokeStyle = d.strokeColor;
      ctx.lineWidth = d.size * d.strokeW;
      ctx.strokeText(row, ax, y);
      if (d.shadow) {
        ctx.shadowColor = 'transparent';
        ctx.shadowBlur = 0;
        ctx.shadowOffsetX = 0;
        ctx.shadowOffsetY = 0;
      }
    } else if (!d.shadow) {
      ctx.shadowColor = 'rgba(0,0,0,.6)';
      ctx.shadowBlur = 18;
    }
    ctx.fillStyle = d.style === 'Light box' && !d.boxColor && d.color.toLowerCase() === '#ffffff' ? '#111' : d.color;
    ctx.fillText(row, ax, y);
  });
  ctx.restore();
}

export function drawTexts(
  ctx: Ctx2D,
  edit: EditState,
  t: number,
  hideTextIndex = -1,
  staticText = false,
): void {
  resize(ctx.canvas.width, ctx.canvas.height);
  const segs = activeSegments(edit);
  const rel = sourceToOutTime(segs, t, edit.speed);
  edit.texts.forEach((item, i) => {
    if (i === hideTextIndex) return;
    if (rel >= item.from - 1e-3 && (item.to == null || rel < item.to)) {
      drawText(ctx, item, staticText ? 9 : rel - item.from);
    }
  });
}

function brand(
  ctx: Ctx2D,
  name: string,
  font = 'DM Sans',
  opacity = 0.88,
  size = 40,
  color = '#ffffff',
  pos: 'top' | 'bottom' = 'top',
  shadow = true,
) {
  ctx.save();
  ctx.font = `700 ${size}px "${font}", system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  if (shadow) {
    ctx.shadowColor = 'rgba(0,0,0,.8)';
    ctx.shadowBlur = Math.max(8, Math.round(size * 0.3));
  }
  ctx.globalAlpha = opacity;
  ctx.fillStyle = color;
  ctx.fillText(name, W / 2, pos === 'bottom' ? H * 0.915 : H * 0.075);
  ctx.restore();
}

export interface WavePalette {
  name: string;
  lowColor: string;
  midColor: string;
  highColor: string;
}

export const WAVE_PALETTES: readonly WavePalette[] = [
  { name: 'Plasma', lowColor: '#ff4818', midColor: '#e130ff', highColor: '#3c68ff' },
  { name: 'Cyber', lowColor: '#ff2a85', midColor: '#8b5cf6', highColor: '#00f0ff' },
  { name: 'Solar', lowColor: '#ff2e00', midColor: '#ff9500', highColor: '#ffe866' },
  { name: 'Matrix', lowColor: '#d4f94e', midColor: '#22c55e', highColor: '#06b6d4' },
  { name: 'Ocean', lowColor: '#00c6ff', midColor: '#2563eb', highColor: '#7c3aed' },
  { name: 'Mono', lowColor: '#ffffff', midColor: '#a3a8a0', highColor: '#5b6158' },
];

export const DEFAULT_WAVE_OPTS: WaveOptions = {
  style: 'spectrum',
  pos: 'bottom',
  height: 0.14,
  window: 3.0,
  gain: 1.0,
  opacity: 1.0,
  lowColor: '#ff4818',
  midColor: '#e130ff',
  highColor: '#3c68ff',
  meterBg: '#080a0e',
  lows: true,
  mids: true,
  highs: true,
  grid: true,
  glow: true,
  meter: true,
  backdrop: true,
};

function sampleHermite(arr: Float32Array, pos: number): number {
  const n = arr.length;
  if (pos < 0 || pos >= n - 1) return 0;
  const i = Math.floor(pos);
  const f = pos - i;
  const p0 = arr[Math.max(0, i - 1)];
  const p1 = arr[i];
  const p2 = arr[Math.min(n - 1, i + 1)];
  const p3 = arr[Math.min(n - 1, i + 2)];
  // Catmull-Rom cubic interpolation for continuous sub-frame motion with zero stair-stepping.
  const f2 = f * f;
  const f3 = f2 * f;
  const v =
    0.5 *
    (2 * p1 +
      (-p0 + p2) * f +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * f2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * f3);
  return v > 0 ? v : 0;
}

function sampleFiltered(arr: Float32Array, sampleT: number, dt: number): number {
  if (sampleT < -dt) return 0;
  const center = sampleT * SPEC_HOP;
  const halfStep = Math.max(0.5, dt * SPEC_HOP * 0.5);
  // 5-tap tent/Gaussian pre-filter suppresses temporal aliasing & shimmering during scroll.
  return (
    sampleHermite(arr, center - halfStep) * 0.12 +
    sampleHermite(arr, center - halfStep * 0.5) * 0.22 +
    sampleHermite(arr, center) * 0.32 +
    sampleHermite(arr, center + halfStep * 0.5) * 0.22 +
    sampleHermite(arr, center + halfStep) * 0.12
  );
}

function drawSpectrumWave(
  ctx: Ctx2D,
  audio: ClipAudio,
  t: number,
  opts: WaveOptions,
  hasProgressBar: boolean,
) {
  const spec = spectrumData(audio);
  const barH = Math.max(72, Math.round(H * Math.min(0.32, Math.max(0.06, opts.height))));
  const bottomOffset = hasProgressBar ? 12 : 0;
  const topY = opts.pos === 'top' ? 0 : H - barH - bottomOffset;
  const cy = topY + barH / 2;
  const meterW = opts.meter ? Math.max(66, Math.round(W * 0.068)) : 0;
  const waveW = W - meterW;
  const maxAmp = barH * 0.44;
  const windowSec = Math.min(6.0, Math.max(1.2, opts.window || 3.0));
  const gain = Math.min(2.2, Math.max(0.4, opts.gain || 1.0));
  const masterAlpha = Math.min(1, Math.max(0.15, opts.opacity ?? 1));
  const cols = Math.max(180, Math.min(640, Math.round(waveW / 2)));
  const dt = windowSec / (cols - 1);
  const invNorm = gain / spec.norm;

  ctx.save();
  ctx.globalAlpha = masterAlpha;

  // Optional dark translucent backing bar so the neon spectrum pops over bright DAW UIs.
  if (opts.backdrop) {
    const bgGrad = ctx.createLinearGradient(0, topY, 0, topY + barH);
    if (opts.pos === 'top') {
      bgGrad.addColorStop(0, rgba(opts.meterBg, 0.88));
      bgGrad.addColorStop(0.86, rgba(opts.meterBg, 0.72));
      bgGrad.addColorStop(1, rgba(opts.meterBg, 0.4));
    } else {
      bgGrad.addColorStop(0, rgba(opts.meterBg, 0.4));
      bgGrad.addColorStop(0.14, rgba(opts.meterBg, 0.72));
      bgGrad.addColorStop(1, rgba(opts.meterBg, 0.88));
    }
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, topY, W, barH);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.fillRect(0, opts.pos === 'top' ? topY + barH - 1 : topY, W, 1);
  }

  // Continuous, anti-aliased sampling across the scrolling window ending at playhead `t`.
  const lowVals = new Float32Array(cols);
  const midVals = new Float32Array(cols);
  const highVals = new Float32Array(cols);
  for (let i = 0; i < cols; i++) {
    const sampleT = t - (cols - 1 - i) * dt;
    if (sampleT < -dt) continue;
    lowVals[i] = Math.min(1, Math.max(0, sampleFiltered(spec.low, sampleT, dt) * invNorm) ** 0.72);
    midVals[i] = Math.min(1, Math.max(0, sampleFiltered(spec.mid, sampleT, dt) * invNorm) ** 0.74);
    highVals[i] = Math.min(1, Math.max(0, sampleFiltered(spec.high, sampleT, dt) * invNorm) ** 0.78);
  }

  const drawBand = (vals: Float32Array, outerColor: string, innerColor: string, scale: number, alpha: number) => {
    const g = ctx.createLinearGradient(0, topY, 0, topY + barH);
    g.addColorStop(0, outerColor);
    g.addColorStop(0.5, innerColor);
    g.addColorStop(1, outerColor);
    ctx.fillStyle = g;
    ctx.globalAlpha = masterAlpha * alpha;

    const dx = waveW / (cols - 1);
    ctx.beginPath();
    ctx.moveTo(0, cy - vals[0] * maxAmp * scale);
    // Smooth quadratic midpoint spline eliminates jagged polygonal spikes.
    for (let i = 1; i < cols - 1; i++) {
      const x1 = i * dx;
      const y1 = cy - vals[i] * maxAmp * scale;
      const mx = (x1 + (i + 1) * dx) * 0.5;
      const my = (y1 + (cy - vals[i + 1] * maxAmp * scale)) * 0.5;
      ctx.quadraticCurveTo(x1, y1, mx, my);
    }
    ctx.lineTo(waveW, cy - vals[cols - 1] * maxAmp * scale);
    ctx.lineTo(waveW, cy + vals[cols - 1] * maxAmp * scale);
    for (let i = cols - 2; i >= 1; i--) {
      const x1 = i * dx;
      const y1 = cy + vals[i] * maxAmp * scale;
      const mx = (x1 + (i - 1) * dx) * 0.5;
      const my = (y1 + (cy + vals[i - 1] * maxAmp * scale)) * 0.5;
      ctx.quadraticCurveTo(x1, y1, mx, my);
    }
    ctx.lineTo(0, cy + vals[0] * maxAmp * scale);
    ctx.closePath();
    ctx.fill();
  };

  ctx.save();
  ctx.beginPath();
  ctx.rect(0, topY, waveW, barH);
  ctx.clip();

  // Render back-to-front with screen blending so overlapping bands fuse cleanly.
  ctx.globalCompositeOperation = 'screen';
  if (opts.highs) {
    if (opts.glow) {
      drawBand(highVals, rgba(opts.highColor, 0.48), rgba(opts.highColor, 0.25), 1.08, 0.55);
    }
    drawBand(highVals, opts.highColor, shiftHex(opts.highColor, 0.24), 0.96, 0.88);
  }
  if (opts.mids) {
    if (opts.glow) {
      drawBand(midVals, rgba(opts.midColor, 0.48), rgba(opts.midColor, 0.28), 0.98, 0.55);
    }
    drawBand(midVals, opts.midColor, shiftHex(opts.midColor, 0.22), 0.84, 0.92);
  }
  if (opts.lows) {
    if (opts.glow) {
      drawBand(lowVals, rgba(opts.lowColor, 0.52), rgba(opts.lowColor, 0.3), 0.82, 0.55);
    }
    drawBand(lowVals, opts.lowColor, shiftHex(opts.lowColor, 0.34), 0.68, 0.95);
  }

  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = masterAlpha;

  if (opts.grid) {
    const lineStep = Math.max(4, Math.round(barH / 22));
    ctx.fillStyle = 'rgba(0, 0, 0, 0.26)';
    for (let y = topY + lineStep; y < topY + barH; y += lineStep) {
      ctx.fillRect(0, y, waveW, 1);
    }
    ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.fillRect(0, Math.round(cy), waveW, 1);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.fillRect(0, Math.round(cy - maxAmp * 0.5), waveW, 1);
    ctx.fillRect(0, Math.round(cy + maxAmp * 0.5), waveW, 1);
  }

  ctx.restore();

  if (opts.meter) {
    const mx = waveW;
    ctx.globalAlpha = masterAlpha;
    ctx.fillStyle = rgba(opts.meterBg, 0.88);
    ctx.fillRect(mx, topY, meterW, barH);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.fillRect(mx, topY, 1, barH);

    const fNow = Math.max(0, Math.min(spec.peak.length - 1, t * SPEC_HOP));
    const idx = Math.floor(fNow);
    const lookback = Math.round(SPEC_HOP * 0.24);
    const startIdx = Math.max(0, idx - lookback);
    let smoothPeak = 0;
    for (let f = startIdx; f <= idx; f++) {
      const ageSec = (fNow - f) / SPEC_HOP;
      const decayed = spec.peak[f] * Math.exp(-ageSec * 11);
      if (decayed > smoothPeak) smoothPeak = decayed;
    }
    const db = Math.max(-60, 20 * Math.log10(smoothPeak + 1e-6));
    const levelFrac = Math.min(1, Math.max(0, (db + 48) / 48));

    const padX = Math.max(6, Math.round(meterW * 0.14));
    const barW = Math.max(6, Math.round(meterW * 0.16));
    const innerH = barH - 16;
    const bx = mx + padX;
    const by = topY + 8;

    ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.fillRect(bx, by, barW, innerH);

    const mg = ctx.createLinearGradient(0, by + innerH, 0, by);
    mg.addColorStop(0, opts.highColor);
    mg.addColorStop(0.58, opts.midColor);
    mg.addColorStop(1, opts.lowColor);
    const fillH = innerH * levelFrac;
    ctx.fillStyle = mg;
    ctx.fillRect(bx, by + innerH - fillH, barW, fillH);

    const bx2 = bx + barW + 3;
    const fillH2 = innerH * Math.max(0, levelFrac * 0.94);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.fillRect(bx2, by, barW, innerH);
    ctx.fillStyle = mg;
    ctx.fillRect(bx2, by + innerH - fillH2, barW, fillH2);

    const fontSize = Math.max(10, Math.min(18, Math.round(meterW * 0.2)));
    ctx.font = `600 ${fontSize}px "Consolas", "DM Sans", monospace`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    ctx.fillStyle = db > -1 ? opts.lowColor : 'rgba(224, 236, 255, 0.88)';
    const label = db <= -59 ? '-inf' : `${db.toFixed(1)}`;
    ctx.fillText(label, mx + meterW - 6, topY + 8);
  }

  ctx.restore();
}

function waveStrip(ctx: Ctx2D, audio: ClipAudio, t: number, edit: EditState) {
  const opts: WaveOptions = { ...DEFAULT_WAVE_OPTS, ...edit.waveOpts };
  if (opts.style !== 'bars') {
    drawSpectrumWave(ctx, audio, t, opts, edit.bar);
    return;
  }
  // Classic bars mode — stretched edge-to-edge across the full canvas width.
  const v = bands(audio.samples, audio.rate, t);
  const gap = W / BARS;
  const barH = Math.max(72, Math.round(H * Math.min(0.32, Math.max(0.06, opts.height))));
  const gain = Math.min(2.2, Math.max(0.4, opts.gain || 1.0));
  const masterAlpha = Math.min(1, Math.max(0.15, opts.opacity ?? 1));
  const bottomOffset = edit.bar ? 12 : 0;
  const cy = opts.pos === 'top' ? barH / 2 + 8 : H - barH / 2 - bottomOffset - 8;
  ctx.save();
  ctx.globalAlpha = masterAlpha;
  ctx.lineCap = 'round';
  ctx.lineWidth = gap * 0.55;
  ctx.strokeStyle = edit.accent;
  if (opts.glow) {
    ctx.shadowColor = edit.accent;
    ctx.shadowBlur = 14;
  } else {
    ctx.shadowColor = 'rgba(0,0,0,.7)';
    ctx.shadowBlur = 10;
  }
  for (let i = 0; i < BARS; i++) {
    const x = (i + 0.5) * gap;
    const y = 3 + Math.min(1, v[i] * gain) * (barH * 0.46);
    ctx.beginPath();
    ctx.moveTo(x, cy - y);
    ctx.lineTo(x, cy + y);
    ctx.stroke();
  }
  ctx.restore();
}

function fill(ctx: Ctx2D, src: CanvasImageSource, sw: number, sh: number, w: number, h: number, zoom = 1, sx = 0) {
  const s = Math.max(w / sw, h / sh) * zoom;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, sx, 0, sw, sh, (w - sw * s) / 2, (h - sh * s) / 2, sw * s, sh * s);
}

function whole(ctx: Ctx2D, sc: Scratch, src: CanvasImageSource, sw: number, sh: number, sx: number) {
  filtered(sc.sctx, 'blur(10px) brightness(0.55)', () =>
    fill(sc.sctx, src, sw, sh, sc.small.width, sc.small.height, 1.15, sx),
  );
  ctx.drawImage(sc.small, 0, 0, W, H);
  const s = Math.min(W / sw, H / sh);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, sx, 0, sw, sh, (W - sw * s) / 2, (H - sh * s) / 2, sw * s, sh * s);
}

export function slice(strip: StripMeta | null | undefined, edit: EditState, t: number, pw: number): [number, number] {
  if (!strip) return [0, pw];
  const sw = strip.w * pw;
  const cut = strip.cuts ? [...strip.cuts].reverse().find((c) => c.t <= t + 1e-3) : undefined;
  const sx =
    edit.follow && edit.line
      ? lineAt(edit.line, t) * pw - edit.linePos * sw
      : (cut?.x ?? strip.x) * pw;
  return [Math.min(pw - sw, Math.max(0, sx)), sw];
}

export interface DrawFrameOptions {
  picture: CanvasImageSource | null;
  pw: number;
  ph: number;
  audio: ClipAudio;
  edit: EditState;
  art: ImageBitmap | null;
  strip: StripMeta | null;
  t: number;
  hideTextIndex?: number;
  baseOnly?: boolean;
  staticText?: boolean;
}

export function drawFrame(
  ctx: Ctx2D,
  { picture, pw, ph, audio, edit, art, strip, t, hideTextIndex = -1, baseOnly = false, staticText = false }: DrawFrameOptions,
): void {
  const sc = resize(ctx.canvas.width, ctx.canvas.height);
  const kick = kickAt(audio, t);
  if (edit.bg === 'visual') visualizer(ctx, audio, t, edit, art);
  else if (picture && pw) {
    const [sx, sw] = slice(edit.bg === 'screen' ? strip : null, edit, t, pw);
    if (edit.fit === 'whole') whole(ctx, sc, picture, sw, ph, sx);
    else fill(ctx, picture, sw, ph, W, H, 1, sx);
  } else {
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, W, H);
  }
  const power = beatPulseAt(audio, edit, t) * edit.motion;
  const activeMoves = activeBeatMoves(edit);
  if (activeMoves.length > 0 && power > 0.01) {
    const hasZoom = activeMoves.includes('Zoom');
    const hasPulse = activeMoves.includes('Pulse');
    const hasShake = activeMoves.includes('Shake');
    const hasFlash = activeMoves.includes('Flash');
    if (hasZoom || hasPulse || hasShake) {
      sc.tctx.drawImage(ctx.canvas, 0, 0);
      const z = 1 + power * (hasZoom ? 0.14 : hasPulse ? 0.06 : 0.02);
      const shake = hasShake ? power * 26 : 0;
      ctx.drawImage(
        sc.tmp,
        (W - W * z) / 2 + Math.sin(t * 91) * shake,
        (H - H * z) / 2 + Math.cos(t * 77) * shake,
        W * z,
        H * z,
      );
    }
    if (hasFlash) {
      ctx.fillStyle = `rgba(255,255,255,${power * 0.45})`;
      ctx.fillRect(0, 0, W, H);
    }
  }
  applyAdjust(ctx, sc, edit.adjust);
  looks[edit.look]?.(ctx, sc, t, kick, edit.accent);
  glow(ctx, sc, edit.glow);
  if (edit.wave) waveStrip(ctx, audio, t, edit);
  if (edit.brand) {
    brand(
      ctx,
      edit.brand,
      edit.brandFont || 'DM Sans',
      edit.brandOpacity ?? 0.88,
      edit.brandSize ?? 40,
      edit.brandColor || '#ffffff',
      edit.brandPos || 'top',
      edit.brandShadow !== false,
    );
  }
  if (!baseOnly) drawTexts(ctx, edit, t, hideTextIndex, staticText);
  const segs = activeSegments(edit);
  const totalOutSec = Math.max(0.05, totalSourceLength(segs) / (edit.speed || 1));
  const nowRel = sourceToOutTime(segs, t, edit.speed);
  const vFadeIn = edit.videoFadeIn ?? 0;
  const vFadeOut = edit.videoFadeOut ?? 0;
  if ((vFadeIn > 0 || vFadeOut > 0) && t >= edit.start && t <= edit.end) {
    const leftRel = totalOutSec - nowRel;
    const visIn = vFadeIn > 0 ? Math.min(1, Math.max(0, nowRel / vFadeIn)) : 1;
    const visOut = vFadeOut > 0 ? Math.min(1, Math.max(0, leftRel / vFadeOut)) : 1;
    const vis = Math.min(visIn, visOut);
    if (vis < 0.999) {
      ctx.save();
      ctx.fillStyle = `rgba(0,0,0,${(1 - vis).toFixed(4)})`;
      ctx.fillRect(0, 0, W, H);
      ctx.restore();
    }
  }
  if (edit.bar) {
    ctx.fillStyle = edit.accent;
    ctx.fillRect(0, H - 12, W * Math.min(1, Math.max(0, nowRel / totalOutSec)), 12);
  }
}
