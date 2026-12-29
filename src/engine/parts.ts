// Undone parts are cut out when the recording is saved: the kept stretches of picture and sound move together.
import {
  Output,
  Mp4OutputFormat,
  BufferTarget,
  CanvasSource,
  AudioBufferSource,
  CanvasSink,
  type Input,
} from 'mediabunny';
import { ipc } from '../lib/ipc';
import type { RecordingPart } from '../types/project';

const FPS = 60;
const HEAD = 44;
const FRAME = 8; // 32-bit float stereo with a 44-byte header

function cutWav(bytes: Uint8Array, spans: Array<[number, number]>): { out: Uint8Array; rate: number } {
  const rate = new DataView(bytes.buffer, bytes.byteOffset).getUint32(24, true);
  const parts = spans.map(([from, to]) =>
    bytes.subarray(HEAD + Math.round((from * rate) / FPS) * FRAME, HEAD + Math.round((to * rate) / FPS) * FRAME),
  );
  const size = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(HEAD + size);
  const head = new DataView(out.buffer);
  out.set(bytes.subarray(0, HEAD));
  head.setUint32(4, size + 36, true);
  head.setUint32(40, size, true);
  let at = HEAD;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return { out, rate };
}

export async function joinParts(
  id: string,
  kept: RecordingPart[],
  inputFor: (source: Blob | ArrayBuffer | Uint8Array) => Input,
  progress: (fraction: number) => void = () => {},
): Promise<ArrayBuffer> {
  const { clip, sound, voice } = await ipc('reel-open', id);
  if (!sound) throw new Error('Missing audio track.');
  const spans: Array<[number, number]> = kept.map((p) => [Math.round(p.from * FPS), Math.round(p.to * FPS)]);
  const music = cutWav(sound, spans);
  const talk = voice ? cutWav(voice, spans) : null;
  const track = await inputFor(new Blob([clip as Uint8Array<ArrayBuffer>])).getPrimaryVideoTrack();
  if (!track) throw new Error('No video track found.');
  const w = await track.getDisplayWidth();
  const h = await track.getDisplayHeight();
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('Canvas 2D unavailable.');

  const target = new BufferTarget();
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target });
  const v = new CanvasSource(canvas, { codec: 'avc', bitrate: w > 1200 ? 32e6 : 20e6, keyFrameInterval: 1 });
  const a = new AudioBufferSource({ codec: 'aac', bitrate: 192e3 });
  output.addVideoTrack(v, { frameRate: FPS });
  output.addAudioTrack(a);
  await output.start();

  const x = new Float32Array(music.out.buffer, HEAD);
  const buffer = new AudioBuffer({ length: Math.max(1, x.length / 2), numberOfChannels: 2, sampleRate: music.rate });
  for (const c of [0, 1]) {
    const d = buffer.getChannelData(c);
    for (let i = 0; i < d.length; i++) d[i] = x[i * 2 + c] || 0;
  }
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
  if (!target.buffer) throw new Error('Output buffer empty.');
  await Promise.all([
    ipc('reel-write', id, 'clip.mp4', target.buffer),
    ipc('reel-write', id, 'sound.wav', music.out),
    talk ? ipc('reel-write', id, 'voice.wav', talk.out) : Promise.resolve(''),
  ]);
  return target.buffer;
}
