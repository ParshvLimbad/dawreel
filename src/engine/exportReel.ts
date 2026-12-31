import {
  AudioBufferSource,
  BufferTarget,
  CanvasSink,
  CanvasSource,
  Mp4OutputFormat,
  Output,
} from 'mediabunny';
import { drawFrame, FORMATS } from './draw';
import { inputFor, outLength } from './editorHelpers';
import { renderSound } from './sound';
import { activeSegments, outToSourceTime } from './timeline';
import type { ClipAudio, EditState, FormatKey, StripMeta } from '../types/project';

export type ExportQuality = 'high' | 'standard' | 'compact';
export type ExportResolution = 'full' | '720p';
export type ExportAudioBitrate = 128000 | 192000 | 320000;

export interface ExportOptions {
  resolution: ExportResolution;
  quality: ExportQuality;
  audioBitrate: ExportAudioBitrate;
  fastStart: boolean;
  saveCoverToo: boolean;
  saveDir: string;
}

export const DEFAULT_EXPORT_OPTIONS: ExportOptions = {
  resolution: 'full',
  quality: 'standard',
  audioBitrate: 192000,
  fastStart: true,
  saveCoverToo: false,
  saveDir: '',
};

export const QUALITY_BITRATES: Record<ExportQuality, number> = {
  high: 18e6,
  standard: 12e6,
  compact: 6e6,
};

export function exportDimensions(format: FormatKey, resolution: ExportResolution): [number, number] {
  const [w, h] = FORMATS[format];
  if (resolution === 'full') return [w, h];
  const scale = 720 / Math.min(w, h);
  const ow = Math.max(2, Math.round((w * scale) / 2) * 2);
  const oh = Math.max(2, Math.round((h * scale) / 2) * 2);
  return [ow, oh];
}

export function estimateExportBytes(
  lengthSec: number,
  options: ExportOptions,
): number {
  const resFactor = options.resolution === '720p' ? 0.55 : 1;
  const vBitrate = QUALITY_BITRATES[options.quality] * resFactor;
  return Math.max(100_000, ((vBitrate + options.audioBitrate) / 8) * Math.max(0.5, lengthSec));
}

export interface RenderReelParams {
  blob: Blob;
  own: File | null;
  buffer: AudioBuffer;
  audio: ClipAudio;
  edit: EditState;
  art: ImageBitmap | null;
  strip: StripMeta | null;
  voice: AudioBuffer | null;
  options?: Partial<ExportOptions>;
  signal?: AbortSignal;
}

export async function renderReel(
  { blob, own, buffer, audio, edit, art, strip, voice, options, signal }: RenderReelParams,
  progress: (fraction: number) => void = () => {},
): Promise<ArrayBuffer> {
  const opts: ExportOptions = { ...DEFAULT_EXPORT_OPTIONS, ...options };
  const FPS = edit.fps;
  const [rw, rh] = FORMATS[edit.format];
  const [ow, oh] = exportDimensions(edit.format, opts.resolution);
  const scaled = ow !== rw || oh !== rh;

  const renderCanvas = new OffscreenCanvas(rw, rh);
  const ctx = renderCanvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('Canvas 2D unavailable.');

  const outCanvas = scaled ? new OffscreenCanvas(ow, oh) : renderCanvas;
  const outCtx = scaled ? outCanvas.getContext('2d', { alpha: false }) : null;
  if (scaled && !outCtx) throw new Error('Canvas 2D unavailable.');

  const resFactor = opts.resolution === '720p' ? 0.55 : 1;
  const videoBitrate = Math.round(QUALITY_BITRATES[opts.quality] * resFactor);

  const target = new BufferTarget();
  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: opts.fastStart ? 'in-memory' : false }),
    target,
  });
  const v = new CanvasSource(outCanvas, { codec: 'avc', bitrate: videoBitrate, keyFrameInterval: 2 });
  const a = new AudioBufferSource({ codec: 'aac', bitrate: opts.audioBitrate });
  output.addVideoTrack(v, { frameRate: FPS });
  output.addAudioTrack(a);
  await output.start();

  try {
    const segs = activeSegments(edit);
    const length = outLength(edit);
    const frames = Math.max(1, Math.round(length * FPS));
    let pictures: AsyncGenerator<{ canvas: CanvasImageSource } | null> | null = null;

    if (edit.bg !== 'visual') {
      const useOwn = edit.bg === 'own' && own;
      const track = await inputFor(useOwn ? own : blob).getPrimaryVideoTrack();
      if (!track) throw new Error('No video track found.');
      const first = await track.getFirstTimestamp();
      const total = await track.computeDuration();
      const at = (i: number) =>
        useOwn
          ? first + ((i / FPS) % Math.max(0.1, total - first))
          : Math.max(first, outToSourceTime(segs, i / FPS, edit.speed));

      pictures = (async function* () {
        const sink = new CanvasSink(track, { poolSize: 3 });
        for (let i = 0; i < frames; ) {
          const run: number[] = [];
          do run.push(at(i++));
          while (i < frames && at(i) > run[run.length - 1]);
          yield* sink.canvasesAtTimestamps(run);
        }
      })();
    }

    const audioDone = renderSound(buffer, edit, audio.peak, voice)
      .then((sound) => a.add(sound))
      .then(() => a.close());
    audioDone.catch(() => {});

    let last: { canvas: CanvasImageSource } | null = null;
    let lastEmit = 0;
    for (let i = 0; i < frames; i++) {
      if (signal?.aborted) {
        throw new DOMException('Export cancelled.', 'AbortError');
      }
      if (pictures) last = (await pictures.next()).value ?? last;
      const p = last?.canvas ?? null;
      const pw = p && 'width' in p ? Number(p.width) : 0;
      const ph = p && 'height' in p ? Number(p.height) : 0;
      drawFrame(ctx, {
        picture: p,
        pw,
        ph,
        audio,
        edit,
        art,
        strip,
        t: outToSourceTime(segs, i / FPS, edit.speed),
      });
      if (outCtx) {
        outCtx.drawImage(renderCanvas, 0, 0, ow, oh);
      }
      await v.add(i / FPS, 1 / FPS);
      const now = performance.now();
      if (i === frames - 1 || now - lastEmit >= 120 || i % 10 === 0) {
        lastEmit = now;
        progress((i + 1) / frames);
        await new Promise((r) => setTimeout(r));
      }
    }

    if (signal?.aborted) {
      throw new DOMException('Export cancelled.', 'AbortError');
    }
    v.close();
    await audioDone;
    await output.finalize();
    if (!target.buffer) throw new Error('Output buffer empty.');
    return target.buffer;
  } catch (e) {
    await output.cancel().catch(() => {});
    throw e;
  }
}
