// npm test: checks the analysis, makes a real screen recording, then exports a generated flash+beep clip with every feature.
import { FORMATS, LOOKS, MOVES } from './draw.js';
import { LINE_FPS } from './follow.js';
import { newer } from './update.js';
import { shade, byHand } from './filter.js';
import { VIZ } from './visuals.js';
import { shiftKey } from './sound.js';
import { Output, Mp4OutputFormat, BufferTarget, CanvasSource, AudioBufferSource, CanvasSink, canEncodeVideo, canEncodeAudio } from '../node_modules/mediabunny/dist/bundles/mediabunny.min.mjs';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// A 4.2 s test clip, 404x720: the picture flashes white exactly while a beep sounds, every 0.8 s from 0.5 s.
async function makeClip() {
  const lit = (t) => t >= 0.5 && (t - 0.5) % 0.8 < 0.15, rate = 48000;
  const c = new OffscreenCanvas(404, 720), x = c.getContext('2d');
  const out = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
  const v = new CanvasSource(c, { codec: 'avc', bitrate: 16e6, keyFrameInterval: 1 }), a = new AudioBufferSource({ codec: 'aac', bitrate: 192e3 });
  out.addVideoTrack(v, { frameRate: 60 });
  out.addAudioTrack(a);
  await out.start();
  const sound = new AudioBuffer({ length: rate * 4.2, numberOfChannels: 2, sampleRate: rate });
  for (const ch of [0, 1]) sound.getChannelData(ch).forEach((_, i, d) => { if (lit(i / rate)) d[i] = 0.5 * Math.sin((2 * Math.PI * 880 * i) / rate); });
  const heard = a.add(sound).then(() => a.close());
  for (let i = 0; i < 252; i++) {
    const t = i / 60;
    x.fillStyle = lit(t + 1e-6) ? '#fff' : '#223'; x.fillRect(0, 0, 404, 720);
    x.fillStyle = '#4c4'; x.fillRect((t * 200) % 400, 500, 30, 100);
    await v.add(t, 1 / 60);
  }
  v.close();
  await heard;
  await out.finalize();
  return out.target.buffer;
}

async function onsets(bytes, { inputFor, decodeAudio }, region) {
  const track = await inputFor(bytes).getPrimaryVideoTrack();
  const c = new OffscreenCanvas(8, 8), x = c.getContext('2d', { willReadFrequently: true });
  const flashes = [], times = [];
  let was = true;
  for await (const f of new CanvasSink(track, { poolSize: 2 }).canvases()) {
    const w = f.canvas.width, h = f.canvas.height;
    x.drawImage(f.canvas, w * region[0], h * region[1], w * 0.1, h * 0.1, 0, 0, 8, 8);
    const d = x.getImageData(4, 4, 1, 1).data, on = d[0] + d[1] + d[2] > 380;
    if (on && !was) flashes.push(f.timestamp);
    was = on; times.push(f.timestamp);
  }
  const { audio } = await decodeAudio(bytes), beeps = [];
  let quiet = 0;
  audio.samples.forEach((s, i) => { if (Math.abs(s) > 0.1) { if (quiet > audio.rate * 0.2) beeps.push(i / audio.rate); quiet = 0; } else quiet++; });
  return { flashes, beeps, frames: times.length, width: await track.getDisplayWidth(), height: await track.getDisplayHeight(), duration: await inputFor(bytes).computeDuration() };
}
function worstOffset(o) {
  const ds = o.beeps.map((b) => Math.min(...o.flashes.map((f) => Math.abs(f - b))));
  return ds.length ? Math.max(...ds) * 1000 : Infinity;
}

export async function run(api) {
  const checks = [], check = (name, ok, info) => checks.push({ name, ok: !!ok, info });
  try {
    // Tempo and loudest part, on generated drum patterns.
    for (const bpm of [84, 126, 140, 174]) {
      const rate = 48000, x = new Float32Array(rate * 16), at = 0.31;
      for (let b = 0; at + (b * 60) / bpm < 15.8; b++) {
        const s = Math.round((at + (b * 60) / bpm) * rate), amp = at + (b * 60) / bpm > 8 ? 0.8 : 0.4;
        for (let i = 0; i < 7000 && s + i < x.length; i++) x[s + i] += amp * Math.exp(-i / 1800) * Math.sin((2 * Math.PI * 60 * i) / rate);
      }
      const a = api.pickSound(x, rate), beat = 60 / bpm, off = Math.abs(((a.phase - at + beat * 1.5) % beat) - beat / 2);
      check(`tempo ${bpm}`, Math.abs(a.bpm - bpm) < 0.3 && off < 0.03, { bpm: a.bpm, offBeatMs: Math.round(off * 1000) });
      if (bpm === 126) check('loudest part', api.loudest(a.full, 5) > 7.5, api.loudest(a.full, 5));
    }
    // Key, on chord progressions with a bass, a kick drum and hiss.
    for (const [key, chords] of [
      ['F minor', [[53, 56, 60], [58, 61, 65], [60, 64, 67], [53, 56, 60]]],
      ['D major', [[50, 54, 57], [55, 59, 62], [57, 61, 64], [50, 54, 57]]],
      ['A minor', [[57, 60, 64], [53, 57, 60], [52, 56, 59], [57, 60, 64]]],
      ['F# major', [[54, 58, 61], [59, 63, 66], [61, 65, 68], [54, 58, 61]]],
      ['C# minor', [[49, 52, 56], [57, 61, 64], [56, 60, 63], [49, 52, 56]]],
    ]) {
      const rate = 48000, x = new Float32Array(rate * 16);
      for (let i = 0; i < x.length; i++) {
        const t = i / rate, bar = chords[Math.floor(t / 2) % 4], beat = t % 0.5;
        for (const n of [...bar, bar[0] - 12]) { const f = 440 * 2 ** ((n - 69) / 12); for (let h = 1; h < 6; h++) x[i] += (0.05 / h) * Math.sin(2 * Math.PI * f * h * t); }
        x[i] += 0.5 * Math.exp(-beat * 18) * Math.sin(2 * Math.PI * 55 * beat) + 0.02 * (Math.random() - 0.5);
      }
      const began = performance.now(), got = api.findKey(x, rate);
      check(`key ${key}`, got === key, { got, ms: Math.round(performance.now() - began) });
    }
    // How long one 1080x1920 frame takes in each step of an export.
    {
      const c = new OffscreenCanvas(1080, 1920), x = c.getContext('2d', { alpha: false }), pic = new OffscreenCanvas(404, 720), spent = {};
      pic.getContext('2d').fillRect(0, 0, 200, 300);
      const time = async (name, n, step) => { const began = performance.now(); for (let i = 0; i < n; i++) await step(i); spent[name] = +((performance.now() - began) / n).toFixed(1); };
      const encode = async (canvas) => {
        const out = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() }), src = new CanvasSource(canvas, { codec: 'avc', bitrate: 12e6 });
        out.addVideoTrack(src, { frameRate: 60 }); await out.start();
        await time(`encode ${canvas.width}`, 40, (i) => { const y = canvas === c ? x : pic.getContext('2d'); y.fillStyle = `hsl(${i * 9} 60% 50%)`; y.fillRect(i * 5, 100, 200, 200); return src.add(i / 60, 1 / 60); });
        await out.finalize();
        return new Blob([out.target.buffer]);
      };
      await time('draw', 20, () => { x.drawImage(pic, 0, 0, 1080, 1920); x.getImageData(0, 0, 1, 1); });
      await time('filter', 20, () => { shade(x, 'contrast(1.08) saturate(0.85)'); x.getImageData(0, 0, 1, 1); });
      const file = await encode(c); await encode(pic);
      const frames = new CanvasSink(await api.inputFor(file).getPrimaryVideoTrack(), { poolSize: 3 }).canvases();
      await time('decode', 40, () => frames.next());
      check('milliseconds per frame', true, spent);
    }
    // The stand-in for canvas filters has to look like the real thing.
    if ('filter' in OffscreenCanvasRenderingContext2D.prototype) {
      const make = () => new OffscreenCanvas(180, 320).getContext('2d', { willReadFrequently: true }), pic = make(), a = make(), b = make(), c = make();
      for (let i = 0; i < 60; i++) { pic.fillStyle = `hsl(${i * 47} ${30 + (i % 5) * 15}% ${10 + (i % 9) * 10}%)`; pic.fillRect((i % 6) * 30, Math.floor(i / 6) * 32, 30, 32); }
      const off = {};
      for (const css of ['contrast(1.08) saturate(0.85) sepia(0.22) brightness(1.03)', 'grayscale(1) contrast(1.2)', 'saturate(1.35) contrast(0.95) brightness(1.05) blur(1px)', 'saturate(2.4) contrast(1.25) hue-rotate(35deg)', 'brightness(0.9) contrast(1.5) blur(6px)']) {
        a.filter = css; a.drawImage(pic.canvas, 0, 0); a.filter = 'none';
        b.drawImage(pic.canvas, 0, 0); shade(b, css);
        c.drawImage(pic.canvas, 0, 0); byHand(c, css);
        const [p, ...others] = [a, b, c].map((v) => v.getImageData(20, 20, 140, 280).data);
        off[css] = others.map((q) => +(p.reduce((sum, v, i) => sum + Math.abs(v - q[i]), 0) / p.length * 4 / 3).toFixed(2));
      }
      check('filter stand-in matches', Math.max(...Object.values(off).flat()) < 3, off);
    }
    check('no key in noise or silence', api.findKey(new Float32Array(48000 * 4), 48000) === '');
    check('key follows the speed', shiftKey('F minor', 0.8) === 'C# minor' && shiftKey('A major', 1) === 'A major', shiftKey('F minor', 0.8));
    check('knows a newer version', newer('v2.1.1', '2.1.0') && newer('v2.10.0', '2.9.9') && newer('v3.0.0', '2.9.9') && !newer('v2.1.0', '2.1.0') && !newer('v2.0.9', '2.1.0') && !newer('v2.9.9', '2.10.0') && !newer('beta', '2.1.0'));
    if (location.search.includes('=tempo')) return;

    // Playhead: starts after 0.5 s, crosses the screen, then the view jumps to a new page at 4 s.
    {
      const c = new OffscreenCanvas(1280, 480), x = c.getContext('2d'), out = new Output({ format: new Mp4OutputFormat(), target: new BufferTarget() });
      const src = new CanvasSource(c, { codec: 'avc', bitrate: 10e6 });
      out.addVideoTrack(src, { frameRate: 60 });
      await out.start();
      const truth = (t) => (t < 0.5 ? 200 : t < 4 ? 200 + (t - 0.5) * 260 : 200 + (t - 4) * 260);
      for (let i = 0; i < 420; i++) {
        const t = i / 60, page = t < 4 ? 0 : 1;
        x.fillStyle = '#34444e'; x.fillRect(0, 0, 1280, 480);
        for (let k = 0; k < 90; k++) { x.fillStyle = `hsl(${(k * 47 + page * 90) % 360} 45% 45%)`; x.fillRect((k * 173 + page * 61) % 1240, ((k * 7) % 12) * 40 + 4, 60 + (k % 5) * 14, 32); }
        x.fillStyle = t % 0.5 < 0.25 ? '#fff' : '#333'; x.fillRect(120, 40, 40, 160); // blinking track lights
        if (t >= 0.5) { x.fillStyle = 'rgba(150,220,60,.25)'; x.fillRect(truth(t) - 8, 0, 8, 480); x.fillStyle = '#a5e83c'; x.fillRect(truth(t), 0, 2, 480); }
        await src.add(t, 1 / 60);
      }
      await out.finalize();
      const blob = new Blob([out.target.buffer]), track = await api.inputFor(blob).getPrimaryVideoTrack(), began = performance.now();
      const line = await api.trackPlayhead(track, 7);
      const errs = line.map((v, i) => Math.abs(v * 1280 - truth(i / LINE_FPS) - 1)).filter((_, i) => Math.abs(i / LINE_FPS - 4) > 0.1 && i / LINE_FPS > 0.6);
      check('playhead found within 2 px', Math.max(...errs) < 2, { worst: Math.max(...errs), ms: Math.round(performance.now() - began) });

      // In the export the line has to stand still.
      const buffer = new AudioBuffer({ length: 48000 * 7, numberOfChannels: 2, sampleRate: 48000 }), samples = new Float32Array(48000 * 7);
      const edit = { ...api.freshEdit(7), start: 1, end: 3.4, brand: '', line, linePos: 0.35, fps: 30 };
      const reel = await api.renderReel({ blob, buffer, audio: { samples, rate: 48000, ...api.pickSound(samples, 48000) }, edit, strip: { x: 0.1, w: 270 / 1280 } });
      await window.daw.call('reel-export', await window.daw.call('reel-create', out.target.buffer, { duration: 7, thumb: '' }), reel); // kept to look at
      const p = new OffscreenCanvas(1080, 1), px = p.getContext('2d', { willReadFrequently: true }), seen = [];
      for await (const f of new CanvasSink(await api.inputFor(new Blob([reel])).getPrimaryVideoTrack()).canvases()) {
        px.drawImage(f.canvas, 0, 0, 1080, 6, 0, 0, 1080, 1);
        const d = px.getImageData(0, 0, 1080, 1).data;
        let s = 0, n = 0;
        for (let i = 0; i < 1080; i++) if (d[i * 4 + 1] > 140 && d[i * 4 + 2] < 120) { s += i; n++; }
        if (n) seen.push(s / n);
      }
      check('locked playhead stands still in the reel', seen.length > 60 && Math.max(...seen) - Math.min(...seen) < 9 && Math.abs(seen[9] - 378) < 12, { frames: seen.length, from: Math.min(...seen), to: Math.max(...seen) });
    }
    if (location.search.includes('=line')) return;

    check('H.264 encoder', await canEncodeVideo('avc', { width: 1080, height: 1920, bitrate: 12e6 }));
    check('AAC encoder', await canEncodeAudio('aac', { numberOfChannels: 2, sampleRate: 48000, bitrate: 192e3 }));

    // A real recording of the screen and system sound: size, length, frame rate and the uncompressed sound.
    const info = await api.openStream();
    check('screen and system sound open', info, info);
    const take = await window.daw.native.record('slice', {});
    await wait(2000);
    await take.output.finalize();
    // Three parts with pauses in between, then the middle one undone.
    const parts = await window.daw.native.record('slice', {}), spans = [];
    for (let i = 0, from = 0; i < 3; i++) {
      await wait(700);
      const to = await parts.pause();
      spans.push({ from, to }); from = to;
      if (i < 2) { await wait(600); await parts.resume(); }
    }
    const total = await parts.output.finalize(), whole = await onsets(parts.output.target.buffer, api, [0.4, 0.4]);
    const wavLength = async (id, file = 'sound') => { const b = (await window.daw.call('reel-open', id))[file], d = new DataView(b.buffer); return d.getUint32(40, true) / d.getUint32(28, true); };
    const pid = await window.daw.call('reel-create', parts.output.target.buffer, { duration: total });
    check('pauses are left out', total > 2 && total < 2.7 && Math.abs(whole.duration - total) < 0.05 && Math.abs((await wavLength(pid)) - total) < 0.018, { total, video: whole.duration, sound: await wavLength(pid), spans });
    const joined = await onsets(await api.joinParts(pid, [spans[0], spans[2]], api.inputFor), api, [0.4, 0.4]), want2 = total - (spans[1].to - spans[1].from);
    check('an undone part is cut out', Math.abs(joined.duration - want2) < 0.05 && Math.abs((await wavLength(pid)) - want2) < 0.03 && joined.width === whole.width, { want: want2, video: joined.duration, sound: await wavLength(pid) });
    const screen = await window.daw.native.record('full', {});
    await wait(1200);
    check('whole screen saves a file', (await screen.output.finalize()) > 1 && /^screen-.*\.mp4$/.test(screen.id), screen.id);
    api.closeStream();
    const real = await onsets(take.output.target.buffer, api, [0.4, 0.4]);
    const { clip: mp4, sound } = await window.daw.call('reel-open', await window.daw.call('reel-create', take.output.target.buffer, { duration: real.duration }));
    const wav = new DataView(sound.buffer), seconds = wav.getUint32(40, true) / wav.getUint32(28, true);
    check('native recording is 9:16 at 60 fps', Math.abs(real.width / real.height - 9 / 16) < 0.01 && Math.abs(real.frames / 60 - real.duration) < 0.08 && Math.abs(real.duration - 2) < 0.5, { ...real, bytes: mp4.length });
    check('native sound is 32-bit float and as long as the picture', wav.getUint16(20, true) === 3 && wav.getUint16(34, true) === 32 && Math.abs(seconds - real.duration) < 0.05, { seconds, rate: wav.getUint32(24, true) });

    const clip = await makeClip();
    const r = await onsets(clip, api, [0.45, 0.1]);
    check('test clip size', r.width === 404 && r.height === 720, `${r.width}x${r.height}`);
    check('test clip length', Math.abs(r.duration - 4.2) < 0.4, r.duration);
    check('test clip frame rate', r.frames / r.duration > 50, r.frames / r.duration);
    check('test clip sync under 40 ms', worstOffset(r) < 40, { ms: worstOffset(r), beeps: r.beeps.length, flashes: r.flashes, at: r.beeps });

    const { buffer, audio } = await api.decodeAudio(clip);
    const blob = new Blob([clip]);
    const base = { ...api.freshEdit(r.duration), start: 0.9, end: 2.5, brand: '' };
    const text = { text: 'sound on for this one please', style: 'Outline', color: '#ffffff', size: 84, y: 0.6, from: 0, to: null };
    const art = new OffscreenCanvas(300, 200), ax = art.getContext('2d');
    ax.fillStyle = '#36c'; ax.fillRect(0, 0, 300, 200); ax.fillStyle = '#fc3'; ax.fillRect(100, 50, 100, 100);
    const free = [...VIZ, 'own', 'Pixel', 'Glitch', 'Neon', 'whole']; // picture moves or changes too much for the flash probe
    const cases = {
      plain: {}, text: { texts: [text] }, own: { bg: 'own', start: 0, end: r.duration },
      slowed: { speed: 0.8, reverb: 0.4 }, sped: { speed: 1.15, fps: 30 }, square: { format: '1:1' }, portrait: { format: '4:5' }, whole: { format: '16:9', fit: 'whole' },
      extras: { move: 'Zoom', bar: true, wave: true, brand: '@dawreel', normalize: true, texts: MOVES.map((move, i) => ({ ...text, move, size: 50, y: 0.4 + i * 0.1 })) },
      ...Object.fromEntries(VIZ.map((viz, i) => [viz, { bg: 'visual', viz, title: i % 3 ? 'Night Drive' : '', artist: 'DawReel', key: 'F minor', bpm: 126, format: Object.keys(FORMATS)[i % 4] }])),
      ...Object.fromEntries(LOOKS.slice(1).map((look) => [look, { look, glow: look === 'Leak' ? 1 : 0 }])),
    };
    // A 1.4 s "own video" that is shorter than the reel, so it has to loop.
    const shortClip = new Blob([await api.renderReel({ blob, buffer, audio, edit: base })]);
    // Three exports at a time.
    const queue = Object.entries(cases);
    const worker = async () => { for (let next; (next = queue.shift());) {
      const [name, change] = next;
      const edit = { ...base, ...change }, began = performance.now();
      const bytes = await api.renderReel({ blob, own: shortClip, buffer, audio, edit, art: ['Ring', 'Vinyl', 'Card'].includes(name) ? art : null });
      const o = await onsets(bytes, api, [0.45, 0.1]), want = (edit.end - edit.start) / edit.speed, [w, h] = FORMATS[edit.format];
      const id = await window.daw.call('reel-create', clip, { duration: r.duration, thumb: '' });
      const file = await window.daw.call('reel-export', id, bytes);
      check(`export ${name}`, o.width === w && o.height === h && Math.abs(o.duration - want) < 0.1 && Math.abs(o.frames - want * edit.fps) <= 1 && (free.includes(name) || worstOffset(o) < 40),
        { ms: Math.round(worstOffset(o)), frames: o.frames, duration: o.duration, speed: `${(want / ((performance.now() - began) / 1000)).toFixed(2)}x`, file });
    } };
    await Promise.all([worker(), worker(), worker()]);
  } catch (e) { check('no exception', false, `${e.stack || e} | ${document.getElementById('hear').textContent}`); } finally {
    window.daw.send('selftest-done', { ok: checks.every((k) => k.ok), checks });
  }
}
