// Finds the DAW's playhead in a full-width recording: the one thin column that differs from the
// still background over most of its height. Works on movement, not color, so any DAW theme is fine.
import { CanvasSink, type InputVideoTrack } from 'mediabunny';

export const LINE_FPS = 30;
const ROWS = 64;

export async function trackPlayhead(
  track: InputVideoTrack,
  duration: number,
  progress: (fraction: number) => void = () => {},
): Promise<number[]> {
  const width = Math.min(1920, await track.getDisplayWidth());
  const size = width * ROWS;
  const c = new OffscreenCanvas(width, ROWS);
  const x = c.getContext('2d', { willReadFrequently: true });
  if (!x) throw new Error('Canvas 2D unavailable.');
  const sink = () => new CanvasSink(track, { width, height: ROWS, fit: 'fill', poolSize: 2 });
  const read = (f: { canvas: CanvasImageSource }) => {
    x.drawImage(f.canvas, 0, 0);
    return x.getImageData(0, 0, width, ROWS).data;
  };

  const gap = Math.min(0.5, duration / 12);
  const times: number[] = [];
  for (let t = gap / 2; t < duration; t += gap) times.push(t);
  const views: Uint8Array[][] = [];
  let last: Uint8Array | null = null;
  for await (const f of sink().canvasesAtTimestamps(times)) {
    if (!f) continue;
    const d = new Uint8Array(read(f));
    let moved = 0;
    if (last) {
      for (let i = 0; i < d.length; i += 16) {
        if (Math.abs(d[i] - last[i]) + Math.abs(d[i + 1] - last[i + 1]) + Math.abs(d[i + 2] - last[i + 2]) > 60) {
          moved++;
        }
      }
    }
    if (!last || moved / (d.length / 16) > 0.18) views.push([]);
    views[views.length - 1].push(d);
    last = d;
  }

  const backs = views
    .filter((v) => v.length >= 3)
    .map((v) => {
      const pick = v.length <= 25 ? v : Array.from({ length: 25 }, (_, i) => v[Math.floor((i * v.length) / 25)]);
      const out = new Uint8Array(size * 4);
      const col = new Uint8Array(pick.length);
      for (let i = 0; i < out.length; i++) {
        if ((i & 3) === 3) continue;
        for (let k = 0; k < pick.length; k++) col[k] = pick[k][i];
        col.sort();
        out[i] = col[pick.length >> 1];
      }
      return out;
    });
  if (!backs.length) throw new Error('No playhead found. The screen changed too much.');

  const count = Math.max(1, Math.floor(duration * LINE_FPS));
  const found = new Float32Array(count).fill(NaN);
  const cover = new Float32Array(width);
  const power = new Float32Array(width);
  let n = 0;
  for await (const f of sink().canvasesAtTimestamps(Array.from({ length: count }, (_, i) => i / LINE_FPS))) {
    const i = n++;
    if (!f) continue;
    const d = read(f);
    let back = backs[0];
    if (backs.length > 1) {
      let least = Infinity;
      for (const b of backs) {
        let s = 0;
        for (let k = 0; k < d.length; k += 52) s += Math.abs(d[k] - b[k]);
        if (s < least) {
          least = s;
          back = b;
        }
      }
    }
    cover.fill(0);
    power.fill(0);
    for (let y = 0, k = 0; y < ROWS; y++) {
      for (let q = 0; q < width; q++, k += 4) {
        const e = Math.max(Math.abs(d[k] - back[k]), Math.abs(d[k + 1] - back[k + 1]), Math.abs(d[k + 2] - back[k + 2]));
        if (e > 26) {
          cover[q] += 1 / ROWS;
          power[q] += e;
        }
      }
    }
    let wide = 0;
    let best = -1;
    for (let q = 0; q < width; q++) {
      if (cover[q] > 0.55) {
        wide++;
        if (best < 0 || power[q] * cover[q] > power[best] * cover[best]) best = q;
      }
    }
    if (best >= 0 && wide < width * 0.12) {
      let s = 0;
      let w = 0;
      for (let q = Math.max(0, best - 2); q <= Math.min(width - 1, best + 2); q++) {
        if (power[q] > power[best] * 0.6) {
          s += (q + 0.5) * power[q];
          w += power[q];
        }
      }
      found[i] = s / w;
    }
    if (i % 60 === 0) {
      progress(i / count);
      await new Promise((r) => setTimeout(r));
    }
  }
  return smooth(found, width);
}

function smooth(raw: Float32Array, width: number): number[] {
  const clean = Array.from(raw, (v, i) => {
    if (Number.isNaN(v)) return v;
    const near = Array.from(raw.subarray(Math.max(0, i - 3), i + 4))
      .filter((z) => !Number.isNaN(z))
      .sort((a, b) => a - b);
    return near.length >= 3 && Math.abs(v - near[near.length >> 1]) < width * 0.012 ? v : NaN;
  });
  const runs: Array<Array<[number, number]>> = [];
  let run: Array<[number, number]> | null = null;
  clean.forEach((v, i) => {
    if (Number.isNaN(v)) return;
    const p = run?.[run.length - 1];
    if (!p || !run || i - p[0] > LINE_FPS * 0.5 || Math.abs(v - p[1]) > width * 0.012 * (i - p[0])) {
      run = [];
      runs.push(run);
    }
    run.push([i, v]);
  });
  const good = runs.filter((r) => r.length >= 8);
  if (good.reduce((s, r) => s + r.length, 0) < Math.max(8, raw.length * 0.1)) {
    throw new Error('No moving playhead found in this take.');
  }

  const fit = (pts: Array<[number, number]>) => {
    let sx = 0;
    let sy = 0;
    let xx = 0;
    let xy = 0;
    for (const [a, b] of pts) {
      sx += a;
      sy += b;
      xx += a * a;
      xy += a * b;
    }
    const m = pts.length;
    const den = m * xx - sx * sx;
    const k = den ? (m * xy - sx * sy) / den : 0;
    const o = (sy - k * sx) / m;
    return (i: number) => o + k * i;
  };
  const out = new Float32Array(raw.length).fill(NaN);
  for (const r of good) {
    const line = fit(r);
    const rms = Math.sqrt(r.reduce((s, [i, v]) => s + (v - line(i)) ** 2, 0) / r.length);
    const from = r[0][0];
    const to = r[r.length - 1][0];
    for (let i = from; i <= to; i++) {
      out[i] = rms < 1.5 ? line(i) : fit(r.filter(([k]) => Math.abs(k - i) <= 9))(i);
    }
  }
  let hold = out.find((v) => !Number.isNaN(v)) ?? 0;
  return Array.from(out, (v) => {
    if (!Number.isNaN(v)) hold = v;
    return Math.round((hold / width) * 1e6) / 1e6;
  });
}

// Playhead position at time t as a fraction of the recording's width.
export function lineAt(line: number[], t: number): number {
  const f = Math.min(line.length - 1, Math.max(0, t * LINE_FPS));
  const i = Math.floor(f);
  const a = line[i];
  const b = line[Math.min(line.length - 1, i + 1)];
  return Math.abs(b - a) > 0.02 ? a : a + (b - a) * (f - i);
}
