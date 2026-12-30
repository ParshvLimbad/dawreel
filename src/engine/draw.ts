// One drawing routine for both the preview and the export, so what you see is what you get.
import { filtered } from './filter';
import { kickAt } from './sound';
import { lineAt } from './follow';
import { bands, visualizer, BARS } from './visuals';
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
} from '../types/project';

type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export const FORMATS: Record<FormatKey, [number, number]> = {
  '9:16': [1080, 1920],
  '4:5': [1080, 1350],
  '1:1': [1080, 1080],
  '16:9': [1920, 1080],
};
export const LOOKS: readonly LookKey[] = ['None', 'Film', 'Mono', 'VHS', 'CRT', 'Leak', 'Dream', 'Neon', 'Pixel', 'Glitch'];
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
  for (const [c, k] of [[sc.tmp, 1], [sc.chan.canvas, 1], [sc.small, 6]] as const) {
    if (c.width !== w / k || c.height !== h / k) {
      c.width = w / k;
      c.height = h / k;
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

const looks: Partial<Record<LookKey, (ctx: Ctx2D, sc: Scratch, t: number, kick: number) => void>> = {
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
};

export function textDefaults(item: TextLayer): ResolvedTextDefaults {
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
    shadow: Boolean(item.shadow),
    shadowColor: item.shadowColor || '#000000',
    shadowBlur: item.shadowBlur ?? 16,
    shadowX: item.shadowX ?? 0,
    shadowY: item.shadowY ?? 6,
  };
}

export function wrapText(ctx: Ctx2D, text: string, max: number): string[] {
  const out: string[] = [];
  for (const para of String(text).replace(/\r\n/g, '\n').split('\n')) {
    const trimmed = para.trim();
    if (!trimmed) {
      out.push('');
      continue;
    }
    let line = '';
    for (const word of trimmed.split(/\s+/)) {
      const next = line ? `${line} ${word}` : word;
      if (line && ctx.measureText(next).width > max) {
        out.push(line);
        line = word;
      } else {
        line = next;
      }
    }
    if (line) out.push(line);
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
  const rel = (t - edit.start) / edit.speed;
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

function waveStrip(ctx: Ctx2D, audio: ClipAudio, t: number, color: string) {
  const v = bands(audio.samples, audio.rate, t);
  const gap = (W * 0.7) / BARS;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineWidth = gap * 0.55;
  ctx.strokeStyle = color;
  ctx.shadowColor = 'rgba(0,0,0,.7)';
  ctx.shadowBlur = 10;
  for (let i = 0; i < BARS; i++) {
    const x = W * 0.15 + (i + 0.5) * gap;
    const y = 3 + v[i] * 75;
    ctx.beginPath();
    ctx.moveTo(x, H * 0.86 - y);
    ctx.lineTo(x, H * 0.86 + y);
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
  const power = kick * edit.motion;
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
  looks[edit.look]?.(ctx, sc, t, kick);
  glow(ctx, sc, edit.glow);
  if (edit.wave) waveStrip(ctx, audio, t, edit.accent);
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
  if (edit.bar) {
    ctx.fillStyle = edit.accent;
    ctx.fillRect(0, H - 12, W * Math.min(1, Math.max(0, (t - edit.start) / (edit.end - edit.start))), 12);
  }
}
