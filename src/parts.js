// Undone parts are cut out when the recording is saved: the kept stretches of picture and sound move together.
import { Output, Mp4OutputFormat, BufferTarget, CanvasSource, AudioBufferSource, CanvasSink } from '../node_modules/mediabunny/dist/bundles/mediabunny.min.mjs';

const FPS = 60, HEAD = 44, FRAME = 8; // the recorder writes 32-bit float stereo with a 44 byte header

function cutWav(bytes, spans) {
  const rate = new DataView(bytes.buffer, bytes.byteOffset).getUint32(24, true);
  const parts = spans.map(([from, to]) => bytes.subarray(HEAD + Math.round((from * rate) / FPS) * FRAME, HEAD + Math.round((to * rate) / FPS) * FRAME));
  const size = parts.reduce((s, p) => s + p.length, 0), out = new Uint8Array(HEAD + size), head = new DataView(out.buffer);
  out.set(bytes.subarray(0, HEAD));
  head.setUint32(4, size + 36, true); head.setUint32(40, size, true);
  let at = HEAD;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return { out, rate };
}

export async function joinParts(id, kept, inputFor, progress = () => {}) {
  const { clip, sound, voice } = await daw.call('reel-open', id);
  const spans = kept.map((p) => [Math.round(p.from * FPS), Math.round(p.to * FPS)]); // whole frames
  const music = cutWav(sound, spans), talk = voice && cutWav(voice, spans);
  const track = await inputFor(new Blob([clip])).getPrimaryVideoTrack(), w = await track.getDisplayWidth(), h = await track.getDisplayHeight();
  const canvas = new OffscreenCanvas(w, h), ctx = canvas.getContext('2d', { alpha: false });
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
  const v = new CanvasSource(canvas, { codec: 'avc', bitrate: w > 1200 ? 32e6 : 20e6, keyFrameInterval: 1 }), a = new AudioBufferSource({ codec: 'aac', bitrate: 192e3 });
  output.addVideoTrack(v, { frameRate: FPS });
  output.addAudioTrack(a);
  await output.start();
  const x = new Float32Array(music.out.buffer, HEAD), buffer = new AudioBuffer({ length: Math.max(1, x.length / 2), numberOfChannels: 2, sampleRate: music.rate });
  for (const c of [0, 1]) { const d = buffer.getChannelData(c); for (let i = 0; i < d.length; i++) d[i] = x[i * 2 + c] || 0; }
  const heard = a.add(buffer).then(() => a.close());
  heard.catch(() => {});
  const times = spans.flatMap(([from, to]) => Array.from({ length: to - from }, (_, i) => (from + i + 0.5) / FPS));
  let n = 0;
  for await (const f of new CanvasSink(track, { poolSize: 3 }).canvasesAtTimestamps(times)) {
    if (f) ctx.drawImage(f.canvas, 0, 0);
    await v.add(n / FPS, 1 / FPS);
    if (n++ % 20 === 0) progress(n / times.length);
  }
  v.close();
  await heard;
  await output.finalize();
  await Promise.all([daw.call('reel-write', id, 'clip.mp4', output.target.buffer), daw.call('reel-write', id, 'sound.wav', music.out), talk && daw.call('reel-write', id, 'voice.wav', talk.out)]);
  return output.target.buffer;
}
