import {
  Output, Mp4OutputFormat, BufferTarget, MediaStreamVideoTrackSource, MediaStreamAudioTrackSource,
  CanvasSource, AudioBufferSource, Input, BlobSource, ALL_FORMATS, CanvasSink,
} from '../node_modules/mediabunny/dist/bundles/mediabunny.min.mjs';
import { drawFrame, FORMATS, LOOKS, STYLES, MOVES, VIZ } from './draw.js';
import { trackPlayhead } from './follow.js';
import { analyse, loudest, soundChain, renderSound } from './sound.js';

const $ = (id) => document.getElementById(id);
const MAX_SECONDS = 180;
const FPS = 60;
const REPLAY = 30;
const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const fine = (s) => `${Math.floor(s / 60)}:${(Math.floor((s % 60) * 10) / 10).toFixed(1).padStart(4, '0')}`;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };

/* ================= capture ================= */

let stream = null, monitor = null, region = null, rec = null, busy = false, starting = false;
const feed = document.createElement('video');
feed.muted = true;

const even = (n) => Math.max(2, Math.floor(n / 2) * 2);
function cropFor(width, height, r) {
  const w = Math.min(even(r.w * width), even(width)), h = Math.min(even(r.h * height), even(height));
  return { left: clamp(even(r.x * width) - (r.x * width < 2 ? 2 : 0), 0, width - w), top: clamp(even(r.y * height) - (r.y * height < 2 ? 2 : 0), 0, height - h), width: w, height: h };
}

function hear(text, cls = '') { $('hear').textContent = text; $('hear').className = cls; }

async function openStream() {
  if (stream || starting) return;
  starting = true;
  try {
    if (daw.native) { // Tauri: Rust records, the page only shows the picture and level it sends
      const info = await daw.native.open();
      stream = { getVideoTracks: () => [{ getSettings: () => info }], getAudioTracks: () => [info], getTracks: () => [] };
      monitor = { ac: { close: () => daw.native.close() }, lastSound: 0 };
      $('rec').disabled = false;
      startReplay();
      return;
    }
    const s = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: FPS, max: FPS } },
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 2 },
    });
    if (!s.getAudioTracks().length) { s.getTracks().forEach((t) => t.stop()); throw new Error('Windows gave no system audio.'); }
    stream = s;
    for (const t of s.getTracks()) t.onended = () => { if (stream === s) { if (rec) stopRecording(); closeStream(); hear('Screen capture ended. Press Record to restart it.', 'bad'); $('rec').disabled = false; } };
    feed.srcObject = s;
    await feed.play();
    const ac = new AudioContext(), an = ac.createAnalyser();
    an.fftSize = 2048;
    ac.createMediaStreamSource(new MediaStream(s.getAudioTracks())).connect(an);
    monitor = { ac, an, buf: new Float32Array(an.fftSize), lastSound: 0 };
    $('rec').disabled = false;
    startReplay();
  } catch (e) {
    hear(`Can't capture: ${e.message}`, 'bad');
    $('rec').disabled = false; // pressing Record retries
  } finally { starting = false; }
}
window.__startCapture = openStream;

function closeStream() {
  stopReplay();
  const s = stream;
  stream = null;
  s?.getTracks().forEach((t) => t.stop());
  feed.srcObject = null;
  monitor?.ac.close();
  monitor = null;
}

function drawLive() {
  if (!stream || !region) return;
  let db;
  if (daw.native) {
    db = daw.native.paint($('live'));
    if (daw.native.error) { rec = null; closeStream(); hear(`Screen capture ended: ${daw.native.error} Press Record to restart it.`, 'bad'); return; }
  } else {
    if (!feed.videoWidth) return;
    const c = cropFor(feed.videoWidth, feed.videoHeight, region);
    $('live').getContext('2d').drawImage(feed, c.left, c.top, c.width, c.height, 0, 0, 270, 480);
    monitor.an.getFloatTimeDomainData(monitor.buf);
    let peak = 0;
    for (const v of monitor.buf) peak = Math.max(peak, Math.abs(v));
    db = 20 * Math.log10(peak + 1e-6);
  }
  $('level').style.height = `${clamp((db + 50) * 2, 0, 100)}%`;
  if (db > -60) monitor.lastSound = performance.now();
  if (monitor.lastSound && performance.now() - monitor.lastSound < 2000) hear('Hearing your DAW', 'ok');
  else hear('No sound yet. Press play in your DAW.');
  if (rec) {
    const s = (performance.now() - rec.at) / 1000;
    $('rec').textContent = `Stop  ${clock(s)}`;
    if (s >= MAX_SECONDS) stopRecording();
  }
}
setInterval(drawLive, 33);

/* ---------- instant replay: two overlapping background recordings, the older always covers the last 30 s ---------- */

let replay = null;
function stopReplay() {
  const r = replay;
  replay = null;
  $('replay').disabled = true;
  if (!r) return;
  clearInterval(r.timer);
  for (const j of r.jobs) j.output.cancel().catch(() => {});
}
async function replayJob(r) {
  const job = await capture();
  if (replay !== r) return job.output.cancel().catch(() => {});
  r.jobs.push(job);
}
async function startReplay() {
  stopReplay();
  if (!$('replayOn').checked || !stream || rec || (!daw.native && !feed.videoWidth)) return;
  const r = (replay = { jobs: [], timer: 0 });
  const fail = (e) => { if (replay === r) { stopReplay(); hear(`Instant replay stopped: ${e.message}`, 'bad'); } };
  try { await replayJob(r); } catch (e) { return fail(e); }
  if (replay !== r) return;
  $('replay').disabled = false;
  r.timer = setInterval(() => {
    if (r.jobs.length > 1) r.jobs.shift().output.cancel().catch(() => {});
    replayJob(r).catch(fail);
  }, (REPLAY + 2) * 1000);
}
async function saveReplay() {
  if (!replay?.jobs.length || busy || rec) return;
  const r = replay, job = r.jobs.shift();
  if ((performance.now() - job.at) / 1000 < 1) { r.jobs.unshift(job); return; }
  stopReplay();
  await saveTake(job, REPLAY);
}

const capture = () => (daw.native ? daw.native.record($('follow').checked, region)
  : record(stream.getVideoTracks()[0], stream.getAudioTracks()[0], region, feed.videoWidth, feed.videoHeight, $('follow').checked));

async function record(videoTrack, audioTrack, r, width, height, wide = false) {
  const strip = wide ? { x: r.x, w: r.w } : null;
  if (wide) r = { ...r, x: 0, w: 1 };
  const crop = cropFor(width, height, r);
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
  const v = new MediaStreamVideoTrackSource(videoTrack, { codec: 'avc', bitrate: wide ? 28e6 : 16e6, keyFrameInterval: 1, transform: { crop } }, { frameRate: FPS });
  const a = new MediaStreamAudioTrackSource(audioTrack, { codec: 'aac', bitrate: 192e3 });
  output.addVideoTrack(v, { frameRate: FPS });
  output.addAudioTrack(a);
  const job = { output, strip, at: performance.now(), error: null };
  for (const src of [v, a]) src.errorPromise.catch((e) => { job.error ??= e; if (rec === job) stopRecording(); });
  await output.start();
  job.at = performance.now();
  return job;
}

async function startRecording() {
  if (rec || busy) return;
  if (!stream) { await daw.call('start-capture'); if (!stream) return; }
  busy = true;
  stopReplay();
  try {
    for (let n = Number($('countdown').value); n > 0; n--) {
      $('rec').textContent = `Starting in ${n}`;
      await daw.call('recording', n);
      await new Promise((ok) => setTimeout(ok, 1000));
    }
    rec = await capture();
    document.body.classList.add('rec');
    $('rec').classList.add('on');
    $('display').disabled = true;
    await daw.call('recording', true);
  } catch (e) { hear(`Recording failed: ${e.message}`, 'bad'); $('rec').textContent = 'Record'; daw.call('recording', false); } finally { busy = false; }
}

async function stopRecording() {
  if (!rec || busy) return;
  const job = rec;
  rec = null;
  await saveTake(job);
}

async function saveTake(job, last = 0) {
  busy = true;
  $('rec').disabled = true;
  $('rec').textContent = 'Saving…';
  try {
    await job.output.finalize();
    if (job.error) throw job.error;
    const bytes = job.output.target.buffer;
    const duration = await clipDuration(bytes);
    const edit = last && duration > last ? { start: duration - last } : null;
    const id = await daw.call('reel-create', bytes, { duration, thumb: await thumbnail(bytes, job.strip), strip: job.strip, edit });
    await openEditor(id);
  } catch (e) {
    alert(`Recording could not be saved: ${e.message}`);
  } finally {
    busy = false;
    document.body.classList.remove('rec');
    $('rec').classList.remove('on');
    $('rec').textContent = 'Record';
    $('rec').disabled = false;
    $('display').disabled = false;
    await daw.call('recording', false);
  }
}

const inputFor = (bytes) => new Input({ source: new BlobSource(bytes instanceof Blob ? bytes : new Blob([bytes])), formats: ALL_FORMATS });
const clipDuration = (bytes) => inputFor(bytes).computeDuration();
async function thumbnail(bytes, strip) {
  const track = await inputFor(bytes).getPrimaryVideoTrack();
  const c = new OffscreenCanvas(72, 128);
  for await (const f of new CanvasSink(track).canvases()) { const w = f.canvas.width; c.getContext('2d').drawImage(f.canvas, (strip?.x ?? 0) * w, 0, (strip?.w ?? 1) * w, f.canvas.height, 0, 0, 72, 128); break; }
  const blob = await c.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
  return new Promise((ok) => { const fr = new FileReader(); fr.onload = () => ok(fr.result); fr.readAsDataURL(blob); });
}

async function listReels() {
  const reels = await daw.call('reel-list');
  $('reels').replaceChildren(...reels.map((r) => el('li', {},
    el('img', { src: r.thumb, alt: '' }),
    el('span', { className: 'grow' },
      new Date(r.created).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }),
      el('small', { textContent: `${clock(r.duration)}, ${r.output ? 'exported' : 'not exported'}` })),
    ...(r.output ? [el('button', { textContent: 'Show', onclick: () => daw.call('reel-show', r.id) })] : []),
    el('button', { textContent: 'Edit', onclick: () => openEditor(r.id).catch((e) => alert(e.message)) }),
    el('button', { textContent: '×', ariaLabel: 'Remove recording', onclick: async () => { if (await daw.call('reel-trash', r.id)) listReels(); } }),
  )));
  if (!reels.length) $('reels').append(el('li', { className: 'hint', textContent: 'Your takes show up here.' }));
}

async function listDisplays() {
  const ds = await daw.call('displays');
  $('display').replaceChildren(...ds.map((d) => el('option', { value: d.id, textContent: `Screen ${d.label}`, selected: d.current })));
}

/* ================= editor ================= */

let ed = null; // { id, edit, audio, buffer, video, own, blob, urls }
const view = $('view').getContext('2d');

const freshEdit = (duration) => ({
  start: 0, end: duration, bpm: 0, snap: false,
  speed: 1, reverb: 0, volume: 1, fadeIn: 0, fadeOut: 0, normalize: false,
  follow: true, linePos: 0.35, line: null, bg: 'screen', viz: 'Ring', art: null, format: '9:16', fit: 'fill',
  look: 'None', glow: 0, move: 'None', motion: 0.6, texts: [],
  bar: false, wave: false, accent: '#d4f94e', brand: localStorage.brand || '', fps: 60,
});

async function decodeAudio(bytes) {
  const ac = new OfflineAudioContext(2, 1, 48000);
  const buffer = await ac.decodeAudioData(bytes.slice(0));
  const samples = new Float32Array(buffer.length);
  for (let c = 0; c < buffer.numberOfChannels; c++) { const d = buffer.getChannelData(c); for (let i = 0; i < d.length; i++) samples[i] += d[i] / buffer.numberOfChannels; }
  return { buffer, audio: { samples, rate: buffer.sampleRate, ...analyse(samples, buffer.sampleRate) } };
}

function loadVideo(url, muted) {
  const v = document.createElement('video');
  v.muted = muted; v.preload = 'auto'; v.src = url;
  return new Promise((ok, no) => {
    v.onseeked = v.onloadeddata = () => ok(v);
    v.onerror = () => no(new Error('This video format is not supported.'));
  });
}

async function loadArt(url) {
  if (!url) return null;
  const img = new Image();
  img.src = url;
  await img.decode();
  return img;
}

// Plays the clip through the same sound chain the export uses.
let deck = null;
function connectSound(video) {
  deck?.ac.close();
  const ac = new AudioContext({ sampleRate: 48000 }), fade = ac.createGain();
  fade.connect(ac.destination);
  deck = { ac, fade, chain: soundChain(ac, ac.createMediaElementSource(video), fade) };
}
function applySound() {
  const { edit, video, own, audio } = ed;
  for (const v of [video, own?.video]) if (v) { v.preservesPitch = false; v.playbackRate = v === video ? edit.speed : 1; }
  deck.chain.set(edit, audio.peak);
}
const outLength = (e) => (e.end - e.start) / e.speed;

async function openEditor(id) {
  const { project, clip, sound } = await daw.call('reel-open', id);
  const bytes = clip.buffer.slice(clip.byteOffset, clip.byteOffset + clip.byteLength);
  const blob = new Blob([bytes], { type: 'video/mp4' });
  const url = URL.createObjectURL(blob);
  const [{ buffer, audio }, video] = await Promise.all([decodeAudio(sound ? sound.buffer : bytes), loadVideo(url, false)]);
  closeStream();
  const edit = { ...freshEdit(project.duration), ...project.edit };
  if (edit.bg === 'own') edit.bg = 'screen'; // the user's own file is not stored with the project
  if (!edit.bpm) edit.bpm = audio.bpm;
  ed = { id, duration: project.duration, edit, audio, buffer, video, blob, url, own: null, art: await loadArt(edit.art), strip: project.strip };
  connectSound(video);
  video.onseeked = paint;
  $('capture').hidden = true; $('editor').hidden = false; $('back').hidden = false;
  $('title').textContent = new Date(project.created).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  $('status').textContent = '';
  await daw.call('overlay-show', false);
  await daw.call('editor-mode', true);
  renderControls();
  drawWave();
  seek(edit.start);
  if (ed.strip && edit.follow && !edit.line) findLine();
}

async function findLine() {
  const mine = ed;
  if (mine.finding) return;
  mine.finding = true;
  try {
    const track = await inputFor(ed.blob).getPrimaryVideoTrack();
    const line = await trackPlayhead(track, ed.duration, (p) => { if (ed === mine && !busy) $('status').textContent = `Finding the playhead ${Math.round(p * 100)}%`; });
    if (ed !== mine) return;
    ed.edit.line = line;
    $('status').textContent = '';
  } catch (e) {
    if (ed !== mine) return;
    ed.edit.follow = false;
    $('status').textContent = e.message;
  } finally { mine.finding = false; }
  renderControls(); changed();
}

async function closeEditor() {
  if (!ed || busy) return;
  ed.video.pause();
  deck.ac.close(); deck = null;
  await saveEdit();
  URL.revokeObjectURL(ed.url);
  if (ed.own) URL.revokeObjectURL(ed.own.url);
  ed = null;
  $('capture').hidden = false; $('editor').hidden = true; $('back').hidden = true;
  $('title').textContent = 'DawReel';
  await daw.call('editor-mode', false);
  await daw.call('overlay-show', $('showFrame').checked);
  listReels();
  await daw.call('start-capture');
}

let saveTimer;
const saveEdit = () => { clearTimeout(saveTimer); return ed ? daw.call('reel-save-edit', ed.id, ed.edit) : null; };
function changed() { clearTimeout(saveTimer); saveTimer = setTimeout(saveEdit, 400); paint(); }

function seek(t) {
  t = clamp(t, 0, ed.duration);
  ed.video.currentTime = t;
  if (ed.own) ed.own.video.currentTime = (Math.max(0, t - ed.edit.start) / ed.edit.speed) % ed.own.video.duration;
  paint();
}

function paint() {
  if (!ed) return;
  const t = ed.video.currentTime, own = ed.edit.bg === 'own' && ed.own, src = own ? own.video : ed.video;
  drawFrame(view, { picture: src, pw: src.videoWidth, ph: src.videoHeight, audio: ed.audio, edit: ed.edit, art: ed.art, strip: ed.strip, t });
  const e = ed.edit, now = (t - e.start) / e.speed, left = (e.end - t) / e.speed;
  if (deck) deck.fade.gain.value = clamp(Math.min(e.fadeIn ? now / e.fadeIn : 1, e.fadeOut ? left / e.fadeOut : 1), 0, 1);
  $('head').style.left = `${(t / ed.duration) * 100}%`;
  $('time').textContent = `${fine(Math.max(0, now))} / ${fine(outLength(e))}`;
  $('play').textContent = ed.video.paused ? 'Play' : 'Pause';
}

(function loop() {
  if (ed && !ed.video.paused) {
    if (ed.video.currentTime >= ed.edit.end || ed.video.ended) { seek(ed.edit.start); ed.video.play(); }
    paint();
  }
  requestAnimationFrame(loop);
})();

function togglePlay() {
  if (!ed || busy) return;
  if (ed.video.paused) {
    const t = ed.video.currentTime;
    if (t < ed.edit.start || t >= ed.edit.end - 0.05) seek(ed.edit.start);
    deck.ac.resume(); ed.video.play(); ed.own?.video.play();
  } else { ed.video.pause(); ed.own?.video.pause(); }
  paint();
}

async function drawWave() {
  const mine = ed, c = $('wave'), x = c.getContext('2d'), { samples } = ed.audio, mid = 128, step = samples.length / c.width;
  x.clearRect(0, 0, c.width, c.height);
  x.fillStyle = '#d4f94e';
  for (let i = 0; i < c.width; i++) {
    let m = 0;
    for (let j = Math.floor(i * step); j < (i + 1) * step; j++) m = Math.max(m, Math.abs(samples[j]));
    x.fillRect(i, mid - m * 48, 1, Math.max(1, m * 96));
  }
  placeTrim();
  const track = await inputFor(ed.blob).getPrimaryVideoTrack();
  const n = 22, w = c.width / n, times = Array.from({ length: n }, (_, i) => ((i + 0.5) / n) * ed.duration);
  let i = 0;
  for await (const f of new CanvasSink(track, { width: w, height: 76, fit: 'cover' }).canvasesAtTimestamps(times)) {
    if (ed !== mine) return;
    if (f) x.drawImage(f.canvas, i * w, 0);
    i++;
  }
}

function placeTrim() {
  const { start, end } = ed.edit, d = ed.duration;
  $('hIn').style.left = $('shadeL').style.width = `${(start / d) * 100}%`;
  $('hOut').style.left = `${(end / d) * 100}%`;
  $('shadeR').style.width = `${(1 - end / d) * 100}%`;
  const out = outLength(ed.edit);
  $('len').textContent = `${(end - start).toFixed(1)} s of ${d.toFixed(1)} s${ed.edit.speed === 1 ? '' : `, plays for ${out.toFixed(1)} s`}`;
}

function snapped(t) {
  const { bpm, snap } = ed.edit;
  if (!snap || !bpm) return t;
  const beat = 60 / bpm;
  return ed.audio.phase + Math.round((t - ed.audio.phase) / beat) * beat;
}
function pickBest(seconds) {
  const e = ed.edit, len = Math.min(seconds * e.speed, ed.duration);
  let start = loudest(ed.audio.full, len);
  if (e.bpm) { const s = ed.audio.phase + Math.round((start - ed.audio.phase) / (60 / e.bpm)) * (60 / e.bpm); if (s >= 0 && s + len <= ed.duration) start = s; }
  e.start = clamp(start, 0, ed.duration - len); e.end = e.start + len;
  placeTrim(); seek(e.start); changed();
}
function setEdge(which, t, exact = false) {
  if (!exact) t = snapped(t);
  const e = ed.edit, min = Math.min(0.5, ed.duration);
  if (which === 'start') e.start = clamp(t, 0, e.end - min); else e.end = clamp(t, e.start + min, ed.duration);
  placeTrim();
  seek(which === 'start' ? e.start : Math.max(e.start, e.end - 0.03));
  changed();
}

const chips = (host, items, current, pick) => host.replaceChildren(...items.map(([value, label]) =>
  el('button', { textContent: label, className: value === current ? 'on' : '', ariaPressed: String(value === current), onclick: () => pick(value) })));

const IDEAS = ['sound on for this one', 'day 12 of making beats', 'who should rap on this?', 'rate it 1 to 10', 'made from one sample', 'turn up the bass'];

function renderControls() {
  const e = ed.edit;
  const pick = (key, then) => (v) => { e[key] = v; then?.(); renderControls(); changed(); };
  [$('view').width, $('view').height] = FORMATS[e.format];
  chips($('speeds'), [[1, 'Original speed'], [0.8, 'Slowed'], [0.9, 'Slightly slowed'], [1.15, 'Sped up']], e.speed, pick('speed', () => { applySound(); placeTrim(); }));
  chips($('viz'), VIZ.map((l) => [l, l]), e.viz, pick('viz'));
  chips($('formats'), Object.keys(FORMATS).map((l) => [l, l]), e.format, pick('format'));
  chips($('fits'), [['fill', 'Fill the shape'], ['whole', 'Show everything, blur the rest']], e.fit, pick('fit'));
  chips($('moves'), ['None', 'Zoom', 'Shake', 'Flash'].map((l) => [l, l]), e.move, pick('move'));
  $('lineRow').hidden = !ed.strip || e.bg !== 'screen'; $('followOn').checked = e.follow;
  $('vizRow').hidden = e.bg !== 'visual';
  $('art').textContent = e.art ? 'Remove cover art' : 'Cover art';
  $('bpm').value = e.bpm || ''; $('snap').checked = e.snap; $('fps').value = e.fps;
  for (const n of document.querySelectorAll('[data-edit]')) { const v = e[n.dataset.edit]; if (n.type === 'checkbox') n.checked = v; else if (n !== document.activeElement) n.value = v; }
  applySound();
  chips($('bg'), [['screen', 'My DAW'], ['visual', 'Visualizer'], ['own', 'My own video']], e.bg, async (v) => {
  if (v === 'own') return $('ownFile').click();
    e.bg = v; renderControls(); changed();
  });
  chips($('looks'), LOOKS.map((l) => [l, l]), e.look, (v) => { e.look = v; renderControls(); changed(); });
  chips($('ideas'), IDEAS.map((l) => [l, l]), null, addText);
  $('texts').replaceChildren(...e.texts.map((item, i) => {
    const input = (props, key, parse = (v) => v) => el('input', { ...props, value: item[key] ?? '', oninput: (ev) => { item[key] = parse(ev.target.value); changed(); } });
    const seconds = (v) => (v === '' ? null : Math.max(0, Number(v)));
    const style = el('select', { ariaLabel: 'Text style', onchange: (ev) => { item.style = ev.target.value; changed(); } },
      ...STYLES.map((s) => el('option', { textContent: s, selected: s === item.style })));
    return el('div', { className: 'text' },
      input({ type: 'text', placeholder: 'Type your text', maxLength: 200, ariaLabel: 'Text' }, 'text'),
      el('div', { className: 'row' }, style,
        el('select', { ariaLabel: 'Text animation', onchange: (ev) => { item.move = ev.target.value; changed(); } },
          ...MOVES.map((m) => el('option', { value: m, textContent: m === 'None' ? 'No animation' : m, selected: m === (item.move || 'None') }))),
        input({ type: 'color', ariaLabel: 'Text color' }, 'color'),
        el('label', {}, 'Size', input({ type: 'range', min: 36, max: 170 }, 'size', Number)),
        el('label', {}, 'Height', input({ type: 'range', min: 0.05, max: 0.95, step: 0.005 }, 'y', Number))),
      el('div', { className: 'row' },
        el('label', {}, 'From', input({ type: 'number', min: 0, step: 0.1, style: 'width:64px' }, 'from', (v) => seconds(v) ?? 0), 's'),
        el('label', {}, 'to', input({ type: 'number', min: 0, step: 0.1, placeholder: 'end', style: 'width:64px' }, 'to', seconds), 's'),
        el('span', { className: 'grow' }),
        el('button', { textContent: 'Remove', onclick: () => { e.texts.splice(i, 1); renderControls(); changed(); } })));
  }));
}

function addText(text = '') {
  ed.edit.texts.push({ text, style: 'Outline', move: 'Pop', color: '#ffffff', size: 84, y: clamp(0.18 + ed.edit.texts.length * 0.12, 0, 0.9), from: 0, to: null });
  renderControls(); changed();
  if (!text) $('texts').lastElementChild.querySelector('input').focus();
}

async function pickOwn(file) {
  const url = URL.createObjectURL(file);
  try {
    const track = await inputFor(file).getPrimaryVideoTrack();
    if (!track || !(await track.canDecode())) throw new Error('This video format is not supported.');
    const video = await loadVideo(url, true);
    video.loop = true; video.onseeked = paint;
    if (ed.own) { ed.own.video.pause(); URL.revokeObjectURL(ed.own.url); }
    ed.own = { file, url, video };
    ed.edit.bg = 'own';
    if (!ed.video.paused) video.play();
    $('status').textContent = '';
    renderControls(); seek(ed.video.currentTime); changed();
  } catch (e) { URL.revokeObjectURL(url); $('status').textContent = e.message; }
}

/* ================= export ================= */

async function renderReel({ blob, own, buffer, audio, edit, art, strip }, progress = () => {}) {
  const FPS = edit.fps, canvas = new OffscreenCanvas(...FORMATS[edit.format]), ctx = canvas.getContext('2d', { alpha: false });
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
  const v = new CanvasSource(canvas, { codec: 'avc', bitrate: 12e6, keyFrameInterval: 2 });
  const a = new AudioBufferSource({ codec: 'aac', bitrate: 192e3 });
  output.addVideoTrack(v, { frameRate: FPS });
  output.addAudioTrack(a);
  await output.start();
  try {
    const length = outLength(edit), frames = Math.max(1, Math.round(length * FPS));
    let pictures = null;
    if (edit.bg !== 'visual') {
      const useOwn = edit.bg === 'own' && own;
      const track = await inputFor(useOwn ? own : blob).getPrimaryVideoTrack();
      const first = await track.getFirstTimestamp(), total = await track.computeDuration();
      const at = (i) => useOwn ? first + ((i / FPS) % Math.max(0.1, total - first)) : Math.max(first, edit.start + (i / FPS) * edit.speed);
      // Own videos loop, so each pass gets its own monotonic decode run.
      pictures = (async function* () {
        const sink = new CanvasSink(track, { poolSize: 3 });
        for (let i = 0; i < frames;) {
          const run = [];
          do run.push(at(i++)); while (i < frames && at(i) > run[run.length - 1]);
          yield* sink.canvasesAtTimestamps(run);
        }
      })();
    }
    const audioDone = renderSound(buffer, edit, audio.peak).then((sound) => a.add(sound)).then(() => a.close());
    audioDone.catch(() => {});
    let last = null;
    for (let i = 0; i < frames; i++) {
      if (pictures) last = (await pictures.next()).value ?? last;
      const p = last?.canvas;
      drawFrame(ctx, { picture: p, pw: p?.width, ph: p?.height, audio, edit, art, strip, t: edit.start + (i / FPS) * edit.speed });
      await v.add(i / FPS, 1 / FPS);
      if (i % 15 === 0) { progress(i / frames); await new Promise((r) => setTimeout(r)); }
    }
    v.close();
    await audioDone;
    await output.finalize();
    return output.target.buffer;
  } catch (e) { await output.cancel().catch(() => {}); throw e; }
}

async function saveCover() {
  if (busy) return;
  paint();
  const blob = await new Promise((ok) => $('view').toBlob(ok, 'image/png'));
  $('status').textContent = `Cover saved to ${await daw.call('reel-cover', ed.id, await blob.arrayBuffer())}`;
}

async function exportReel() {
  if (busy) return;
  if (ed.strip && ed.edit.follow && !ed.edit.line) { $('status').textContent = 'Still finding the playhead. Try again in a moment.'; return; }
  busy = true;
  ed.video.pause(); ed.own?.video.pause(); paint();
  const controls = document.querySelectorAll('#editor button, #editor input, #editor select, #back');
  controls.forEach((c) => { c.disabled = true; });
  try {
    await saveEdit();
    const bytes = await renderReel({ ...ed, own: ed.own?.file }, (p) => { $('export').textContent = `Exporting ${Math.round(p * 100)}%`; });
    const file = await daw.call('reel-export', ed.id, bytes);
    $('status').replaceChildren(`Saved to ${file} `, el('button', { textContent: 'Show file', onclick: () => daw.call('reel-show', ed.id) }));
  } catch (e) { $('status').textContent = `Export failed: ${e.message}`; } finally {
    busy = false;
    controls.forEach((c) => { c.disabled = false; });
    $('export').textContent = 'Export reel';
  }
}

/* ================= wiring ================= */

function wire() {
  $('rec').onclick = () => (rec ? stopRecording() : startRecording());
  daw.on('toggle-record', () => { if (!ed) $('rec').click(); });
  daw.on('save-replay', saveReplay);
  let settle;
  daw.on('region', (r) => { if (rec) return; region = r; if (replay) stopReplay(); clearTimeout(settle); settle = setTimeout(startReplay, 700); });
  $('replay').onclick = saveReplay;
  $('replayOn').checked = localStorage.replay === '1'; $('replay').hidden = !$('replayOn').checked;
  $('replayOn').onchange = (e) => { localStorage.replay = e.target.checked ? '1' : '0'; $('replay').hidden = !e.target.checked; startReplay(); };
  $('follow').checked = localStorage.follow === '1';
  $('follow').onchange = (e) => { localStorage.follow = e.target.checked ? '1' : '0'; startReplay(); };
  $('countdown').value = localStorage.countdown || '0';
  $('countdown').onchange = (e) => { localStorage.countdown = e.target.value; };
  $('min').onclick = () => daw.call('win-min');
  $('close').onclick = async () => { if (busy || rec) return; await saveEdit(); daw.call('win-close'); };
  $('back').onclick = closeEditor;
  $('showFrame').onchange = (e) => daw.call('overlay-show', e.target.checked);
  $('display').onchange = async (e) => { closeStream(); await daw.call('display-set', Number(e.target.value)); await daw.call('start-capture'); };
  $('play').onclick = togglePlay;
  $('export').onclick = exportReel;
  $('addText').onclick = () => addText();
  $('cover').onclick = () => saveCover().catch((e) => { $('status').textContent = e.message; });
  for (const n of document.querySelectorAll('[data-edit]')) n.oninput = () => {
    const key = n.dataset.edit;
    ed.edit[key] = n.type === 'checkbox' ? n.checked : n.type === 'range' ? Number(n.value) : n.value;
    if (key === 'brand') localStorage.brand = n.value;
    if (['reverb', 'volume', 'normalize'].includes(key)) applySound();
    changed();
  };
  $('bpm').onchange = (e) => { ed.edit.bpm = clamp(Number(e.target.value) || ed.audio.bpm, 40, 250); e.target.value = ed.edit.bpm; changed(); };
  $('followOn').onchange = (e) => { ed.edit.follow = e.target.checked; if (e.target.checked && !ed.edit.line) findLine(); changed(); };
  $('snap').onchange = (e) => { ed.edit.snap = e.target.checked; changed(); };
  $('fps').onchange = (e) => { ed.edit.fps = Number(e.target.value); changed(); };
  $('best15').onclick = () => pickBest(15);
  $('best30').onclick = () => pickBest(30);
  $('art').onclick = () => { if (ed.edit.art) { ed.edit.art = ed.art = null; renderControls(); changed(); } else $('artFile').click(); };
  $('artFile').onchange = async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const bmp = await createImageBitmap(file), k = Math.min(1, 900 / Math.max(bmp.width, bmp.height)), c = document.createElement('canvas');
      c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      ed.edit.art = c.toDataURL('image/jpeg', 0.9); ed.art = await loadArt(ed.edit.art);
      renderControls(); changed();
    } catch { $('status').textContent = 'That image could not be opened.'; }
  };

  // Drag text up and down on the preview.
  let held = null;
  const heightAt = (e) => { const c = $('view'), r = c.getBoundingClientRect(), h = Math.min(r.height, (r.width * c.height) / c.width); return (e.clientY - r.top - (r.height - h) / 2) / h; };
  $('view').onpointerdown = (e) => {
    if (busy) return;
    const y = heightAt(e);
    held = ed.edit.texts.filter((x) => Math.abs(x.y - y) < 0.07).sort((a, b) => Math.abs(a.y - y) - Math.abs(b.y - y))[0] || null;
    if (held) $('view').setPointerCapture(e.pointerId); else togglePlay();
  };
  $('view').onpointermove = (e) => { if (held) { held.y = clamp(heightAt(e), 0.03, 0.97); changed(); } };
  $('view').onpointerup = $('view').onpointercancel = () => { if (held) { held = null; renderControls(); } };
  $('ownFile').onchange = (e) => { if (e.target.files[0]) pickOwn(e.target.files[0]); e.target.value = ''; };
  addEventListener('keydown', (e) => { if (ed && !busy && /^Key[IO]$/.test(e.code) && !e.ctrlKey && !/INPUT|SELECT/.test(e.target.tagName)) setEdge(e.code === 'KeyI' ? 'start' : 'end', ed.video.currentTime); if (ed && e.code === 'Space' && !/INPUT|SELECT|BUTTON/.test(e.target.tagName)) { e.preventDefault(); togglePlay(); } });

  const trim = $('trim');
  let grab = null;
  const timeAt = (e) => { const r = trim.getBoundingClientRect(); return ((e.clientX - r.left) / r.width) * ed.duration; };
  trim.onpointerdown = (e) => {
    if (busy) return;
    grab = e.target === $('hIn') ? 'start' : e.target === $('hOut') ? 'end' : 'head';
    if (grab !== 'head') ed.video.pause();
    trim.setPointerCapture(e.pointerId); trim.onpointermove(e);
  };
  trim.onpointermove = (e) => { if (grab === 'head') seek(timeAt(e)); else if (grab) setEdge(grab, timeAt(e)); };
  trim.onpointerup = trim.onpointercancel = () => { grab = null; };
  for (const [id, key] of [['hIn', 'start'], ['hOut', 'end']]) $(id).onkeydown = (e) => {
    const d = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (d && !busy) { e.preventDefault(); setEdge(key, ed.edit[key] + d * (ed.edit.snap && ed.edit.bpm ? 60 / ed.edit.bpm : e.shiftKey ? 0.5 : 1 / 30)); }
  };
}

async function init() {
  wire();
  region = await daw.call('region-get');
  await Promise.all([listReels(), listDisplays()]);
  await daw.call('start-capture');
}

if (location.search.includes('selftest')) import('./selftest.js').then((m) => m.run({ record, renderReel, decodeAudio, inputFor, openStream: () => daw.call('start-capture'), getStream: () => stream, freshEdit, trackPlayhead, pickSound: analyse, loudest }));
else init();
