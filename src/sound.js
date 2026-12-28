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
    set(edit, peak) {
      dry.gain.value = levelFor(edit, peak) * (1 - edit.reverb * 0.35);
      wet.gain.value = levelFor(edit, peak) * edit.reverb * 0.9;
      out.disconnect();
      // The limiter delays sound slightly, so it only joins in when something can actually clip.
      if (edit.reverb > 0 || levelFor(edit, peak) * peak > 1) out.connect(limit).connect(output); else { limit.disconnect(); out.connect(output); }
    },
  };
}

export async function renderSound(buffer, edit, peak) {
  const rate = 48000, seconds = (edit.end - edit.start) / edit.speed, len = Math.max(1, Math.round(seconds * rate));
  const ac = new OfflineAudioContext(2, len, rate), src = ac.createBufferSource();
  src.buffer = buffer; src.playbackRate.value = edit.speed;
  const chain = soundChain(ac, src, ac.destination);
  chain.set(edit, peak);
  const g = chain.out.gain, fi = Math.max(0.008, Math.min(edit.fadeIn, seconds / 2)), fo = Math.max(0.008, Math.min(edit.fadeOut, seconds / 2)); // 8 ms avoids clicks at the cuts
  g.setValueAtTime(0, 0); g.linearRampToValueAtTime(1, fi);
  g.setValueAtTime(1, Math.max(fi, seconds - fo)); g.linearRampToValueAtTime(0, seconds);
  src.start(0, edit.start, edit.end - edit.start);
  return ac.startRendering();
}
