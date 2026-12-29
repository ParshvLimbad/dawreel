// Beat analysis and the sound chain. The same chain runs live in the preview and offline in the export.
const HOP = 200; // analysis frames per second

export function analyse(samples, rate) {
  const step = rate / HOP, n = Math.max(1, Math.floor(samples.length / step));
  const low = new Float32Array(n), full = new Float32Array(n);
  const k = 1 - Math.exp((-2 * Math.PI * 150) / rate);
  let lp = 0, peak = 0;
  for (let i = 0; i < n; i++) {
    let a = 0, b = 0;
    const from = Math.floor(i * step), to = Math.floor((i + 1) * step);
    for (let j = from; j < to; j++) { const s = samples[j]; lp += k * (s - lp); a += lp * lp; b += s * s; const m = Math.abs(s); if (m > peak) peak = m; }
    low[i] = Math.sqrt(a / (to - from)); full[i] = Math.sqrt(b / (to - from));
  }
  const onset = new Float32Array(n);
  for (let i = 4; i < n; i++) onset[i] = Math.max(0, low[i] - low[i - 4]) + 0.5 * Math.max(0, full[i] - full[i - 4]);
  const top = [...onset].sort((x, y) => x - y)[Math.floor(n * 0.985)] || 1e-6;
  const kick = new Float32Array(n);
  for (let i = 0; i < n; i++) kick[i] = Math.max(Math.min(1, onset[i] / (top + 1e-4)), i ? kick[i - 1] * 0.975 : 0);
  return { kick, peak, full, ...tempo(onset) };
}

function tempo(onset) {
  const n = onset.length;
  if (n < HOP * 3) return { bpm: 0, phase: 0 };
  let mean = 0;
  for (const v of onset) mean += v / n;
  const x = onset.map((v) => v - mean), maxLag = Math.min(n - 1, HOP * 8), ac = new Float32Array(maxLag + 1);
  for (let lag = 0; lag <= maxLag; lag++) { let s = 0; for (let i = lag; i < n; i++) s += x[i] * x[i - lag]; ac[lag] = s / (n - lag); }
  if (ac[0] <= 1e-12) return { bpm: 0, phase: 0 };
  const at = (l) => { const i = Math.floor(l), f = l - i; return i + 1 > maxLag ? 0 : Math.max(ac[i], ac[i + 1], ac[i] * (1 - f) + ac[i + 1] * f); };
  let best = -Infinity, bpm = 0;
  for (let b = 70; b < 180; b += 0.1) {
    const lag = (60 / b) * HOP;
    let s = 0, c = 0;
    for (let m = 1; m <= 8 && lag * m < maxLag; m++) { s += at(lag * m); c++; }
    const score = (s / c) * Math.exp(-0.5 * (Math.log2(b / 122) / 0.7) ** 2); // people mostly write near 120
    if (score > best) { best = score; bpm = b; }
  }
  // Second pass: long lags pin the tempo down far more precisely.
  const rough = bpm, line = (l) => { const i = Math.floor(l), f = l - i; return i + 1 > maxLag ? 0 : ac[i] * (1 - f) + ac[i + 1] * f; };
  best = -Infinity;
  for (let b = rough - 1.5; b <= rough + 1.5; b += 0.05) {
    const lag = (60 / b) * HOP;
    let s = 0, c = 0;
    for (let m = 1; lag * m < maxLag; m++) { s += line(lag * m); c++; }
    if (s / c > best) { best = s / c; bpm = b; }
  }
  bpm = Math.abs(bpm - Math.round(bpm)) < 0.35 ? Math.round(bpm) : Math.round(bpm * 10) / 10;
  return { bpm, phase: beatPhase(onset, bpm) };
}

export function beatPhase(onset, bpm) {
  const per = (60 / bpm) * HOP;
  let best = -1, phase = 0;
  for (let p = 0; p < per; p++) { let s = 0; for (let i = p; i < onset.length; i += per) s += onset[Math.floor(i)]; if (s > best) { best = s; phase = p; } }
  return phase / HOP;
}

// In-place radix-2 FFT.
export function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let k = n >> 1;
    for (; j & k; k >>= 1) j ^= k;
    j ^= k;
    if (i < j) { let q = re[i]; re[i] = re[j]; re[j] = q; q = im[i]; im[i] = im[j]; im[j] = q; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1, ang = (-2 * Math.PI) / len;
    for (let k = 0; k < half; k++) {
      const c = Math.cos(ang * k), s = Math.sin(ang * k);
      for (let i = k; i < n; i += len) {
        const a = re[i + half] * c - im[i + half] * s, b = re[i + half] * s + im[i + half] * c;
        re[i + half] = re[i] - a; im[i + half] = im[i] - b; re[i] += a; im[i] += b;
      }
    }
  }
}

/* ---------- key ---------- */

export const NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
// How much each scale step tends to sound in major and minor music (Krumhansl and Kessler).
const PROFILES = {
  major: [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88],
  minor: [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17],
};
function likeness(a, b, shift) {
  const ma = a.reduce((s, v) => s + v) / 12, mb = b.reduce((s, v) => s + v) / 12;
  let ab = 0, aa = 0, bb = 0;
  for (let i = 0; i < 12; i++) { const x = a[(i + shift) % 12] - ma, y = b[i] - mb; ab += x * y; aa += x * x; bb += y * y; }
  return ab / Math.sqrt(aa * bb || 1);
}
// Adds up which notes ring out over the whole take and finds the scale that fits best. '' if nothing does.
export function findKey(samples, rate) {
  const n = 16384, seconds = samples.length / rate, step = Math.max(0.35, seconds / 180), chroma = new Float64Array(12);
  const re = new Float32Array(n), im = new Float32Array(n), mag = new Float32Array(n / 2);
  const lo = Math.floor((100 * n) / rate), hi = Math.ceil((2000 * n) / rate);
  for (let t = 0; t + n / rate <= Math.max(seconds, n / rate); t += step) {
    const from = Math.floor(t * rate);
    for (let i = 0; i < n; i++) { re[i] = (samples[from + i] || 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n)); im[i] = 0; }
    fft(re, im);
    let top = 0;
    for (let i = lo - 1; i <= hi + 1; i++) { mag[i] = Math.hypot(re[i], im[i]); if (mag[i] > top) top = mag[i]; }
    if (top < 1) continue;
    const one = new Float64Array(12);
    let sum = 0;
    for (let i = lo; i <= hi; i++) {
      if (mag[i] < top * 0.03 || mag[i] < mag[i - 1] || mag[i] < mag[i + 1]) continue; // only clear peaks: drums and noise have few
      const d = mag[i - 1] - 2 * mag[i] + mag[i + 1], at = i + (d ? (0.5 * (mag[i - 1] - mag[i + 1])) / d : 0);
      const note = 69 + 12 * Math.log2((at * rate) / n / 440), near = Math.round(note);
      if (Math.abs(note - near) > 0.35) continue;
      const w = Math.sqrt(mag[i]);
      one[((near % 12) + 12) % 12] += w; sum += w;
    }
    if (sum) for (let i = 0; i < 12; i++) chroma[i] += one[i] / sum;
  }
  let best = 0.45, key = '';
  for (const [mode, p] of Object.entries(PROFILES)) for (let k = 0; k < 12; k++) { const m = likeness([...chroma], p, k); if (m > best) { best = m; key = `${NOTES[k]} ${mode}`; } }
  return key;
}
// Slowing down or speeding up moves the key too.
export function shiftKey(key, speed) {
  const [note, ...rest] = key.split(' '), i = NOTES.indexOf(note);
  return i < 0 ? key : [NOTES[(i + Math.round(12 * Math.log2(speed)) + 120) % 12], ...rest].join(' ');
}

export const kickAt = (audio, t) => audio.kick?.[Math.max(0, Math.round(t * HOP))] || 0;

// Start of the loudest stretch of the given length.
export function loudest(full, seconds) {
  const len = Math.round(seconds * HOP);
  if (len >= full.length) return 0;
  let sum = 0;
  for (let i = 0; i < len; i++) sum += full[i] ** 2;
  let best = sum, at = 0;
  for (let i = len; i < full.length; i++) { sum += full[i] ** 2 - full[i - len] ** 2; if (sum > best * 1.0001) { best = sum; at = i - len + 1; } }
  return at / HOP;
}

export const levelFor = (edit, peak) => (edit.normalize && peak > 0.001 ? Math.min(8, 0.89 / peak) : 1) * edit.volume;

function room(ac) {
  const len = Math.floor(ac.sampleRate * 2.6), buf = ac.createBuffer(2, len, ac.sampleRate);
  let s = 12345;
  for (let c = 0; c < 2; c++) { const d = buf.getChannelData(c); for (let i = 0; i < len; i++) { s = (s * 1664525 + 1013904223) >>> 0; d[i] = (s / 2147483648 - 1) * (1 - i / len) ** 3; } }
  return buf;
}

export function soundChain(ac, input, output) {
  const dry = ac.createGain(), wet = ac.createGain(), verb = ac.createConvolver(), out = ac.createGain(), limit = ac.createDynamicsCompressor();
  verb.buffer = room(ac);
  Object.assign(limit.threshold, { value: -2 }); limit.knee.value = 0; limit.ratio.value = 20; limit.attack.value = 0.002; limit.release.value = 0.1;
  input.connect(dry).connect(out);
  input.connect(verb).connect(wet).connect(out);
  return {
    out,
    set(edit, peak, voice = false) {
      dry.gain.value = levelFor(edit, peak) * (1 - edit.reverb * 0.35);
      wet.gain.value = levelFor(edit, peak) * edit.reverb * 0.9;
      out.disconnect();
      // The limiter delays sound slightly, so it only joins in when something can actually clip.
      if (voice || edit.reverb > 0 || levelFor(edit, peak) * peak > 1) out.connect(limit).connect(output); else { limit.disconnect(); out.connect(output); }
    },
  };
}

export async function renderSound(buffer, edit, peak, voice = null) {
  const rate = 48000, seconds = (edit.end - edit.start) / edit.speed, len = Math.max(1, Math.round(seconds * rate));
  const ac = new OfflineAudioContext(2, len, rate), src = ac.createBufferSource();
  src.buffer = buffer; src.playbackRate.value = edit.speed;
  const chain = soundChain(ac, src, ac.destination);
  chain.set(edit, peak, !!voice);
  if (voice) {
    const v = ac.createBufferSource(), level = ac.createGain();
    v.buffer = voice; v.playbackRate.value = edit.speed; level.gain.value = edit.voice;
    v.connect(level).connect(chain.out);
    v.start(0, edit.start, edit.end - edit.start);
  }
  const g = chain.out.gain, fi = Math.max(0.008, Math.min(edit.fadeIn, seconds / 2)), fo = Math.max(0.008, Math.min(edit.fadeOut, seconds / 2)); // 8 ms avoids clicks at the cuts
  g.setValueAtTime(0, 0); g.linearRampToValueAtTime(1, fi);
  g.setValueAtTime(1, Math.max(fi, seconds - fo)); g.linearRampToValueAtTime(0, seconds);
  src.start(0, edit.start, edit.end - edit.start);
  return ac.startRendering();
}
