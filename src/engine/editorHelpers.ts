import { ALL_FORMATS, BlobSource, CanvasSink, Input } from 'mediabunny';
import { analyse } from './sound';
import { readStorage } from '../lib/format';
import type { ClipAudio, EditState, StripMeta } from '../types/project';

export const outLength = (e: Pick<EditState, 'start' | 'end' | 'speed' | 'segments'>): number => {
  const segs =
    e.segments && e.segments.length > 0
      ? e.segments
      : [{ start: e.start, end: e.end }];
  const sum = segs.reduce((acc, s) => acc + Math.max(0, s.end - s.start), 0);
  return Math.max(0.05, sum / (e.speed || 1));
};

export function freshEdit(duration: number): EditState {
  return {
    start: 0,
    end: duration,
    bpm: 0,
    phase: 0,
    snap: false,
    speed: 1,
    reverb: 0,
    volume: 1,
    voice: 1,
    fadeIn: 0,
    fadeOut: 0,
    normalize: false,
    follow: true,
    linePos: 0.35,
    line: null,
    bg: 'screen',
    viz: 'Ring',
    art: null,
    title: '',
    artist: readStorage('artist', ''),
    key: null,
    format: '9:16',
    fit: 'fill',
    look: 'None',
    glow: 0,
    move: 'None',
    motion: 0.6,
    texts: [],
    bar: false,
    wave: false,
    accent: '#d4f94e',
    brand: readStorage('brand', ''),
    brandFont: readStorage('brandFont', 'DM Sans'),
    brandOpacity: Math.min(1, Math.max(0.1, Number(readStorage('brandOpacity', '0.88')) || 0.88)),
    fps: 60,
  };
}

export const inputFor = (bytes: Blob | ArrayBuffer | Uint8Array): Input => {
  const blob =
    bytes instanceof Blob
      ? bytes
      : bytes instanceof ArrayBuffer
        ? new Blob([bytes])
        : new Blob([bytes as Uint8Array<ArrayBuffer>]);
  return new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
};

export const clipDuration = (bytes: Blob | ArrayBuffer | Uint8Array): Promise<number> =>
  inputFor(bytes).computeDuration();

export async function decodeAudio(bytes: ArrayBuffer): Promise<{ buffer: AudioBuffer; audio: ClipAudio }> {
  const ac = new OfflineAudioContext(2, 1, 48000);
  const buffer = await ac.decodeAudioData(bytes.slice(0));
  const samples = new Float32Array(buffer.length);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const d = buffer.getChannelData(c);
    for (let i = 0; i < d.length; i++) samples[i] += d[i] / buffer.numberOfChannels;
  }
  return {
    buffer,
    audio: { samples, rate: buffer.sampleRate, ...analyse(samples, buffer.sampleRate) },
  };
}

export const decodeOnly = (bytes: ArrayBuffer): Promise<AudioBuffer> =>
  new OfflineAudioContext(2, 1, 48000).decodeAudioData(bytes.slice(0));

export function loadVideo(url: string, muted: boolean): Promise<HTMLVideoElement> {
  const v = document.createElement('video');
  v.muted = muted;
  v.preload = 'auto';
  v.src = url;
  return new Promise((ok, no) => {
    v.onseeked = v.onloadeddata = () => ok(v);
    v.onerror = () => no(new Error('This video format is not supported.'));
  });
}

export async function loadArt(url: string | null): Promise<ImageBitmap | null> {
  if (!url) return null;
  const img = new Image();
  img.src = url;
  await img.decode();
  return await createImageBitmap(img);
}

export async function thumbnail(
  bytes: Blob | ArrayBuffer | Uint8Array,
  strip: StripMeta | null | undefined,
): Promise<string> {
  const track = await inputFor(bytes).getPrimaryVideoTrack();
  if (!track) return '';
  const c = new OffscreenCanvas(72, 128);
  const ctx = c.getContext('2d');
  if (!ctx) return '';
  for await (const f of new CanvasSink(track).canvases()) {
    const w = f.canvas.width;
    ctx.drawImage(f.canvas, (strip?.x ?? 0) * w, 0, (strip?.w ?? 1) * w, f.canvas.height, 0, 0, 72, 128);
    break;
  }
  const blob = await c.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
  return new Promise((ok) => {
    const fr = new FileReader();
    fr.onload = () => ok(String(fr.result ?? ''));
    fr.readAsDataURL(blob);
  });
}
