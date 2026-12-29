import { findUpdate } from './update.js';
import './aac.js';
import {
  Output, Mp4OutputFormat, BufferTarget,
  CanvasSource, AudioBufferSource, Input, BlobSource, ALL_FORMATS, CanvasSink,
} from '../node_modules/mediabunny/dist/bundles/mediabunny.min.mjs';
import { drawFrame, FORMATS, LOOKS, STYLES, MOVES } from './draw.js';
import { trackPlayhead } from './follow.js';
import { analyse, findKey, loudest, NOTES, shiftKey, soundChain, renderSound } from './sound.js';
import { joinParts } from './parts.js';
import { VIZ } from './visuals.js';

const $ = (id) => document.getElementById(id);
const MAX_SECONDS = 180, MAX_SCREEN = 3 * 3600;
const REPLAY = 30;
const clock = (s) => `${s >= 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}` : Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const fine = (s) => `${Math.floor(s / 60)}:${(Math.floor((s % 60) * 10) / 10).toFixed(1).padStart(4, '0')}`;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };

/* ================= capture ================= */

let live = false, lastSound = 0, lastVoice = 0, region = null, rec = null, busy = false, starting = false, said = '';
let full = localStorage.full === '1';

function hear(text, cls = '') { $('hear').textContent = text; $('hear').className = cls; }
const note = (...parts) => $('note').replaceChildren(...parts.map((p) => (typeof p === 'string' ? daw.words(p) : p)));

async function openStream() {
  if (live || starting) return;
  starting = true;
  try {
    let info;
    const open = (mic) => daw.native.open({ mic, full });
    try { info = await open(localStorage.mic || null); } catch (e) {
      if (!localStorage.mic) throw e;
      // Recording without the microphone beats not recording at all.
      note(`${e.message ?? e}`);
      localStorage.mic = ''; $('mic').value = ''; $('micMeter').hidden = true;
      info = await open(null);
    }
    live = true;
    lastSound = 0;
    startReplay();
    return info;
  } catch (e) { hear(`Can't capture: ${e.message ?? e}`, 'bad'); } finally {
    starting = false;
    $('rec').disabled = false; // pressing Record retries
  }
}
window.__startCapture = openStream;

function closeStream() {
  stopReplay();
  if (live) daw.native.close();
  live = false;
}
async function reopen() { closeStream(); await daw.call('start-capture'); }

// Time recorded so far, without pauses.
const recorded = () => (rec ? rec.base + (rec.paused ? 0 : (performance.now() - rec.at) / 1000) : 0);
const keptTime = () => recorded() - rec.parts.reduce((s, p) => s + (p.gone ? p.to - p.from : 0), 0);

// Shows the state of the recording here and on the frame.
function tell(count = 0) {
  const on = !!rec, time = on ? clock(keptTime()) : '', paused = on && rec.paused, undo = paused && rec.parts.some((p) => !p.gone);
  $('rec').textContent = count ? `Starting in ${count}` : on ? `${paused ? (rec.full ? 'Finish' : 'Make the reel') : 'Stop'}  ${time}` : full ? 'Record the screen' : 'Record';
  $('rec').classList.toggle('on', on);
  $('pause').hidden = !on; $('pause').textContent = paused ? 'Record more' : 'Pause';
  $('undo').hidden = !undo || rec.full;
  document.body.classList.toggle('rec', on); document.body.classList.toggle('paused', paused);
  for (const n of document.querySelectorAll('#display, #mic, #modes button, #follow, #replayOn')) n.disabled = on || !!count;
  const now = JSON.stringify({ on, paused, count, time, undo });
  if (now !== said) { said = now; daw.call('recording', JSON.parse(now)); }
}

function drawLive() {
  if (!live) return;
  const { sound, mic } = daw.native.paint($('live'));
  if (daw.native.error) {
    const why = daw.native.error;
    rec = null;
    closeStream(); tell();
    hear(`Screen capture ended: ${why} Press Record to restart it.`, 'bad');
    return;
  }
  const show = (el, db) => { const h = `${Math.round(clamp((db + 50) * 2, 0, 100))}%`; if (el.style.height !== h) el.style.height = h; };
  show($('level'), sound); show($('micLevel'), mic);
  const now = performance.now();
  if (sound > -60) lastSound = now;
  if (mic > -45) lastVoice = now;
  const [text, cls] = lastSound && now - lastSound < 2000 ? [`Hearing your DAW${localStorage.mic && lastVoice && now - lastVoice < 2000 ? ' and you' : ''}`, 'ok'] : ['No sound yet. Press play in your DAW.', ''];
  if ($('hear').textContent !== text) hear(text, cls);
  if (rec) {
    tell();
    if (!rec.paused && recorded() >= (rec.full ? MAX_SCREEN : MAX_SECONDS)) stopRecording();
  }
}
setInterval(drawLive, 60);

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
  if (!$('replayOn').checked || !live || rec || full) return;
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

const capture = () => daw.native.record($('follow').checked ? 'wide' : 'slice', region);

async function startRecording() {
  if (rec || busy) return;
  if (!live) { await daw.call('start-capture'); if (!live) return; }
  busy = true;
  stopReplay();
  note();
  try {
    for (let n = Number($('countdown').value); n > 0; n--) {
      tell(n);
      await new Promise((ok) => setTimeout(ok, 1000));
    }
    const job = await (full ? daw.native.record('full', region) : capture());
    rec = { ...job, full, base: 0, at: performance.now(), paused: false, parts: [{ from: 0, to: null, x: region?.x ?? 0 }] };
  } catch (e) { note(`Recording failed: ${e.message ?? e}`); } finally { busy = false; tell(); }
}

// Pause, move the frame if you like, and carry on in the same reel.
async function togglePause() {
  if (!rec || busy) return;
  busy = true;
  try {
    if (rec.paused) {
      await rec.resume();
      rec.at = performance.now(); rec.paused = false;
      rec.parts.push({ from: rec.base, to: null, x: region?.x ?? 0 });
    } else {
      rec.base = await rec.pause();
      rec.paused = true;
      rec.parts.at(-1).to = rec.base;
    }
  } catch (e) { note(`${e.message ?? e}`); } finally { busy = false; if (rec) tell(); }
}
function undoPart() {
  const last = rec?.paused && !rec.full && rec.parts.findLast((p) => !p.gone);
  if (last) { last.gone = true; tell(); }
}

async function stopRecording() {
  if (!rec || busy) return;
  const job = rec;
  if (job.full) return saveScreen(job);
  if (job.parts.every((p) => p.gone)) { rec = null; job.output.cancel(); tell(); startReplay(); return; } // every part was undone
  rec = null;
  await saveTake(job);
}

// A whole-screen recording is already a finished file.
async function saveScreen(job) {
  busy = true;
  $('rec').disabled = true;
  try {
    const seconds = await job.output.finalize();
    note(`Saved ${clock(seconds)} to Videos\\DawReel `, el('button', { textContent: 'Show file', onclick: () => daw.call('reel-show', job.id) }), ' ', el('button', { textContent: 'Send to phone', onclick: () => sendToPhone(job.id) }));
  } catch (e) { note(`Recording could not be saved: ${e.message ?? e}`); } finally { rec = null; busy = false; $('rec').disabled = false; tell(); startReplay(); }
}

async function saveTake(job, last = 0) {
  busy = true;
  $('rec').disabled = true;
  try {
    const seconds = await job.output.finalize();
    if (job.error) throw job.error;
    let bytes = job.output.target.buffer, cuts = null;
    if (job.parts) {
      job.parts.at(-1).to ??= seconds;
      const kept = job.parts.filter((p) => !p.gone && p.to - p.from > 0.02);
      const meta = { duration: seconds, thumb: '', strip: job.strip };
      if (kept.length < job.parts.length) {
        const id = await daw.call('reel-create', bytes, meta);
        bytes = await joinParts(id, kept, inputFor, (p) => { $('rec').textContent = `Joining parts ${Math.round(p * 100)}%`; });
        job.id = id;
      }
      let t = 0;
      cuts = kept.map((p) => { const c = { t, x: p.x }; t += p.to - p.from; return c; });
    }
    const duration = await clipDuration(bytes);
    const edit = last && duration > last ? { start: duration - last } : null;
    const strip = job.strip && { ...job.strip, x: cuts?.[0].x ?? job.strip.x };
    const id = await daw.call('reel-create', bytes, { id: job.id, duration, thumb: await thumbnail(bytes, strip), strip, cuts, edit });
    await openEditor(id);
  } catch (e) {
    alert(`Recording could not be saved: ${e.message ?? e}`);
  } finally {
    busy = false;
    $('rec').disabled = false;
    tell();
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
    ...(r.output ? [el('button', { textContent: 'Show', onclick: () => daw.call('reel-show', r.id) }), el('button', { textContent: 'Phone', title: 'Send the exported reel to your phone', onclick: () => sendToPhone(r.id) })] : []),
    el('button', { textContent: 'Edit', onclick: () => openEditor(r.id).catch((e) => alert(e.message)) }),
    el('button', { textContent: '×', ariaLabel: 'Remove recording', onclick: async () => { if (await daw.call('reel-trash', r.id)) listReels(); } }),
  )));
  if (!reels.length) $('reels').append(el('li', { className: 'hint', textContent: 'Your takes show up here.' }));
}

async function listMicrophones() {
  const all = await daw.call('microphones');
  $('mic').replaceChildren(el('option', { value: '', textContent: 'No microphone' }), ...all.map((m) => el('option', { value: m.id, textContent: m.name })));
  if (!all.some((m) => m.id === localStorage.mic)) localStorage.mic = '';
  $('mic').value = localStorage.mic; $('micMeter').hidden = !localStorage.mic;
}

function showMode() {
  chips($('modes'), [[false, 'Reel'], [true, 'Whole screen']], full, async (v) => { if (rec || busy || v === full) return; full = v; localStorage.full = v ? '1' : '0'; showMode(); await reopen(); });
  document.body.classList.toggle('full', full);
  for (const n of document.querySelectorAll('.reelOnly')) n.hidden = full;
  $('replay').hidden = full || !$('replayOn').checked;
  $('modeHint').textContent = daw.words(full ? 'Records the whole screen straight to an MP4 in Videos\\DawReel, up to 3 hours.' : 'Pause to move the frame and record the next part. 3 minutes max.');
  daw.call('overlay-show', !full && $('showFrame').checked);
  tell();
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
  speed: 1, reverb: 0, volume: 1, voice: 1, fadeIn: 0, fadeOut: 0, normalize: false,
  follow: true, linePos: 0.35, line: null, bg: 'screen', viz: 'Ring', art: null, title: '', artist: localStorage.artist || '', key: null, format: '9:16', fit: 'fill',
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
const decodeOnly = (bytes) => new OfflineAudioContext(2, 1, 48000).decodeAudioData(bytes.slice(0));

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
  deck = { ac, fade, chain: soundChain(ac, ac.createMediaElementSource(video), fade), voice: ac.createGain(), talking: null };
  deck.voice.connect(deck.chain.out);
}
// The microphone track runs next to the video and starts over whenever the video jumps.
function speak() {
  const d = deck;
  if (!d) return;
  try { d.talking?.stop(); } catch { /* not started */ }
  d.talking = null;
  if (!ed?.voice || ed.video.paused || ed.video.seeking) return;
  const s = d.ac.createBufferSource();
  s.buffer = ed.voice; s.playbackRate.value = ed.edit.speed;
  s.connect(d.voice);
  s.start(0, ed.video.currentTime);
  d.talking = s;
}
function applySound() {
  const { edit, video, own, audio } = ed;
  for (const v of [video, own?.video]) if (v) { v.preservesPitch = false; v.playbackRate = v === video ? edit.speed : 1; }
  deck.chain.set(edit, audio.peak, !!ed.voice);
  deck.voice.gain.value = edit.voice;
  if (deck.talking && deck.talking.playbackRate.value !== edit.speed) speak();
}
const outLength = (e) => (e.end - e.start) / e.speed;

async function openEditor(id) {
  const { project, clip, sound, voice } = await daw.call('reel-open', id);
  const bytes = clip.buffer.slice(clip.byteOffset, clip.byteOffset + clip.byteLength);
  const blob = new Blob([bytes], { type: 'video/mp4' });
  const url = URL.createObjectURL(blob);
  const [{ buffer, audio }, video, talk] = await Promise.all([decodeAudio(sound ? sound.buffer : bytes), loadVideo(url, false), voice ? decodeOnly(voice.buffer) : null]);
  closeStream();
  const edit = { ...freshEdit(project.duration), ...project.edit };
  if (edit.bg === 'own') edit.bg = 'screen'; // the user's own file is not stored with the project
  if (!edit.bpm) edit.bpm = audio.bpm;
  audio.key = findKey(audio.samples, audio.rate);
  edit.key ??= audio.key;
  ed = { id, duration: project.duration, edit, audio, buffer, video, blob, url, own: null, art: await loadArt(edit.art), strip: project.strip && { ...project.strip, cuts: project.cuts }, cuts: project.cuts, voice: talk };
  connectSound(video);
  video.onseeked = () => { paint(); speak(); };
  video.onplaying = video.onpause = video.onseeking = video.onwaiting = speak;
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
  await daw.call('overlay-show', !full && $('showFrame').checked);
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
  x.fillStyle = '#ffc53d';
  for (const q of ed.cuts?.slice(1) || []) x.fillRect((q.t / ed.duration) * c.width - 1, 76, 3, 104); // where a new part begins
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
  $('voiceRow').hidden = !ed.voice;
  $('keyHint').textContent = e.speed === 1 || !e.key ? '' : `Shown as ${Math.round(e.bpm * e.speed)} BPM, ${shiftKey(e.key, e.speed)} at this speed.`;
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

async function renderReel({ blob, own, buffer, audio, edit, art, strip, voice }, progress = () => {}) {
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
    const audioDone = renderSound(buffer, edit, audio.peak, voice).then((sound) => a.add(sound)).then(() => a.close());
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
    $('status').replaceChildren(`Saved to ${file} `, el('button', { textContent: 'Show file', onclick: () => daw.call('reel-show', ed.id) }), ' ', el('button', { textContent: 'Send to phone', onclick: () => sendToPhone(ed.id) }));
  } catch (e) { $('status').textContent = `Export failed: ${e.message}`; } finally {
    busy = false;
    controls.forEach((c) => { c.disabled = false; });
    $('export').textContent = 'Export reel';
  }
}

/* ================= send to phone ================= */

let watching = 0;
async function sendToPhone(id, ip = null) {
  clearInterval(watching);
  const say = (t) => { $('phoneState').textContent = t; };
  try {
    const { url, qr, networks, ip: used } = await daw.call('share-start', id, ip);
    const c = $('qr'), x = c.getContext('2d'), quiet = 4, k = 8;
    c.width = c.height = (qr.length + quiet * 2) * k;
    x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.fillStyle = '#000';
    qr.forEach((row, y) => [...row].forEach((on, i) => { if (on === '1') x.fillRect((i + quiet) * k, (y + quiet) * k, k, k); }));
    c.hidden = false;
    $('phoneUrl').textContent = url;
    $('networks').hidden = networks.length < 2;
    $('networks').replaceChildren(...networks.map((n) => el('option', { value: n.ip, textContent: `${n.name} (${n.ip})`, selected: n.ip === used })));
    $('networks').onchange = (e) => sendToPhone(id, e.target.value);
    say('Waiting for your phone');
    watching = setInterval(async () => {
      const s = await daw.call('share-state').catch(() => 3);
      say(['Waiting for your phone', 'Opened on your phone. Tap Save there.', 'Saved to your phone.', 'Sharing has ended. Close this and press Send to phone again.'][s]);
      if (s === 3) clearInterval(watching);
    }, 700);
  } catch (e) { $('qr').hidden = true; $('networks').hidden = true; $('phoneUrl').textContent = ''; say(`${e.message ?? e}`); }
  if (!$('phone').open) $('phone').showModal();
}

/* ================= wiring ================= */

function wire() {
  $('rec').onclick = () => (rec ? stopRecording() : startRecording());
  daw.on('press', (key) => { if (!ed) ({ record: () => $('rec').click(), pause: togglePause, undo: undoPart, replay: saveReplay })[key]?.(); });
  $('pause').onclick = togglePause; $('undo').onclick = undoPart;
  $('mic').onchange = async (e) => { localStorage.mic = e.target.value; $('micMeter').hidden = !e.target.value; note(); await reopen(); };
  $('phoneClose').onclick = () => $('phone').close();
  $('phone').onclose = () => { clearInterval(watching); daw.call('share-stop'); };
  $('keys').replaceChildren(...NOTES.flatMap((n) => [el('option', { value: `${n} minor` }), el('option', { value: `${n} major` })]));
  let settle;
  daw.on('region', (r) => { region = r; if (rec) return; if (replay) stopReplay(); clearTimeout(settle); settle = setTimeout(startReplay, 700); });
  $('replay').onclick = saveReplay;
  $('replayOn').checked = localStorage.replay === '1'; 
  $('replayOn').onchange = (e) => { localStorage.replay = e.target.checked ? '1' : '0'; $('replay').hidden = !e.target.checked; startReplay(); };
  $('follow').checked = localStorage.follow === '1';
  $('follow').onchange = (e) => { localStorage.follow = e.target.checked ? '1' : '0'; startReplay(); };
  $('countdown').value = localStorage.countdown || '0';
  $('countdown').onchange = (e) => { localStorage.countdown = e.target.value; };
  $('update').onclick = () => daw.call('update-open');
  $('min').onclick = () => daw.call('win-min');
  $('close').onclick = async () => { if (busy || rec) { note('Stop the recording first.'); return; } await saveEdit(); daw.call('win-close'); };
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
    if (key === 'brand' || key === 'artist') localStorage[key] = n.value;
    if (['reverb', 'volume', 'normalize', 'voice'].includes(key)) applySound();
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
  for (const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); walk.nextNode();) walk.currentNode.data = daw.words(walk.currentNode.data);
  for (const n of document.querySelectorAll('[title]')) n.title = daw.words(n.title);
  region = await daw.call('region-get');
  await Promise.all([listReels(), listDisplays(), listMicrophones()]);
  showMode();
  findUpdate(await daw.call('app-version'), daw.mac).then((v) => { $('update').hidden = !v; $('update').title = `DawReel ${v} is out. Opens the download page.`; });
  await daw.call('start-capture');
}

if (location.search.includes('selftest')) import('./selftest.js').then((m) => m.run({ renderReel, decodeAudio, inputFor, openStream, closeStream, freshEdit, trackPlayhead, pickSound: analyse, loudest, findKey, joinParts }));
else init();
