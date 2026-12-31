// npm test: checks the analysis, makes a real screen recording, then exports a generated flash+beep clip with every feature.
import {
  AudioBufferSource,
  BufferTarget,
  canEncodeAudio,
  canEncodeVideo,
  CanvasSink,
  CanvasSource,
  Mp4OutputFormat,
  Output,
  type Input,
  type InputVideoTrack,
} from 'mediabunny';
import { FORMATS, LOOKS, MOVES } from './engine/draw';
import { byHand, shade } from './engine/filter';
import { LINE_FPS } from './engine/follow';
import { shiftKey } from './engine/sound';
import { newer } from './engine/update';
import { VIZ } from './engine/visuals';
import type { RenderReelParams } from './engine/exportReel';
import type { ClipAudio, EditState, RecordingPart, TextLayer } from './types/project';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface SelftestApi {
  renderReel(params: RenderReelParams, progress?: (f: number) => void): Promise<ArrayBuffer>;
  decodeAudio(bytes: ArrayBuffer): Promise<{ buffer: AudioBuffer; audio: ClipAudio }>;
  inputFor(bytes: Blob | ArrayBuffer | Uint8Array): Input;
  openStream(): Promise<Record<string, unknown> | undefined>;
  closeStream(): void;
  freshEdit(duration: number): EditState;
  trackPlayhead(track: InputVideoTrack, duration: number, progress?: (f: number) => void): Promise<number[]>;
  pickSound(samples: Float32Array, rate: number): Omit<ClipAudio, 'samples' | 'rate'>;
  loudest(full: Float32Array, seconds: number): number;
  findKey(samples: Float32Array, rate: number): string;
  joinParts(
    id: string,
    kept: RecordingPart[],
    inputFor: (src: Blob | ArrayBuffer | Uint8Array) => Input,
    progress?: (f: number) => void,
  ): Promise<ArrayBuffer>;
}

async function makeClip(): Promise<ArrayBuffer> {
  const lit = (t: number) => t >= 0.5 && (t - 0.5) % 0.8 < 0.15;
  const rate = 48000;
  const c = new OffscreenCanvas(404, 720);
  const x = c.getContext('2d')!;
  const target = new BufferTarget();
  const out = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target });
  const v = new CanvasSource(c, { codec: 'avc', bitrate: 16e6, keyFrameInterval: 1 });
  const a = new AudioBufferSource({ codec: 'aac', bitrate: 192e3 });
  out.addVideoTrack(v, { frameRate: 60 });
  out.addAudioTrack(a);
  await out.start();
  const sound = new AudioBuffer({ length: rate * 4.2, numberOfChannels: 2, sampleRate: rate });
  for (const ch of [0, 1]) {
    sound.getChannelData(ch).forEach((_, i, d) => {
      if (lit(i / rate)) d[i] = 0.5 * Math.sin((2 * Math.PI * 880 * i) / rate);
    });
  }
  const heard = a.add(sound).then(() => a.close());
  for (let i = 0; i < 252; i++) {
    const t = i / 60;
    x.fillStyle = lit(t + 1e-6) ? '#fff' : '#223';
    x.fillRect(0, 0, 404, 720);
    x.fillStyle = '#4c4';
    x.fillRect((t * 200) % 400, 500, 30, 100);
    await v.add(t, 1 / 60);
  }
  v.close();
  await heard;
  await out.finalize();
  return target.buffer!;
}

interface OnsetResult {
  flashes: number[];
  beeps: number[];
  frames: number;
  width: number;
  height: number;
  duration: number;
}

async function onsets(bytes: ArrayBuffer, api: SelftestApi, region: [number, number]): Promise<OnsetResult> {
  const track = (await api.inputFor(bytes).getPrimaryVideoTrack())!;
  const c = new OffscreenCanvas(8, 8);
  const x = c.getContext('2d', { willReadFrequently: true })!;
  const flashes: number[] = [];
  const times: number[] = [];
  let was = true;
  for await (const f of new CanvasSink(track, { poolSize: 2 }).canvases()) {
    const w = f.canvas.width;
    const h = f.canvas.height;
    x.drawImage(f.canvas, w * region[0], h * region[1], w * 0.1, h * 0.1, 0, 0, 8, 8);
    const d = x.getImageData(4, 4, 1, 1).data;
    const on = d[0] + d[1] + d[2] > 380;
    if (on && !was) flashes.push(f.timestamp);
    was = on;
    times.push(f.timestamp);
  }
  const { audio } = await api.decodeAudio(bytes);
  const beeps: number[] = [];
  let quiet = 0;
  audio.samples.forEach((s, i) => {
    if (Math.abs(s) > 0.1) {
      if (quiet > audio.rate * 0.2) beeps.push(i / audio.rate);
      quiet = 0;
    } else quiet++;
  });
  return {
    flashes,
    beeps,
    frames: times.length,
    width: await track.getDisplayWidth(),
    height: await track.getDisplayHeight(),
    duration: await api.inputFor(bytes).computeDuration(),
  };
}

function worstOffset(o: OnsetResult): number {
  const ds = o.beeps.map((b) => Math.min(...o.flashes.map((f) => Math.abs(f - b))));
  return ds.length ? Math.max(...ds) * 1000 : Infinity;
}

export async function run(api: SelftestApi): Promise<void> {
  const checks: Array<{ name: string; ok: boolean; info?: unknown }> = [];
  const check = (name: string, ok: unknown, info?: unknown) => {
    checks.push({ name, ok: Boolean(ok), info });
  };
  const daw = window.daw!;

  try {
    for (const bpm of [84, 126, 140, 174]) {
      const rate = 48000;
      const x = new Float32Array(rate * 16);
      const at = 0.31;
      for (let b = 0; at + (b * 60) / bpm < 15.8; b++) {
        const s = Math.round((at + (b * 60) / bpm) * rate);
        const amp = at + (b * 60) / bpm > 8 ? 0.8 : 0.4;
        for (let i = 0; i < 7000 && s + i < x.length; i++) {
          x[s + i] += amp * Math.exp(-i / 1800) * Math.sin((2 * Math.PI * 60 * i) / rate);
        }
      }
      const a = api.pickSound(x, rate);
      const beat = 60 / bpm;
      const off = Math.abs(((a.phase - at + beat * 1.5) % beat) - beat / 2);
      check(`tempo ${bpm}`, Math.abs(a.bpm - bpm) < 0.3 && off < 0.03, {
        bpm: a.bpm,
        offBeatMs: Math.round(off * 1000),
      });
      if (bpm === 126) check('loudest part', api.loudest(a.full, 5) > 7.5, api.loudest(a.full, 5));
    }

    for (const [key, chords] of [
      ['F minor', [[53, 56, 60], [58, 61, 65], [60, 64, 67], [53, 56, 60]]],
      ['D major', [[50, 54, 57], [55, 59, 62], [57, 61, 64], [50, 54, 57]]],
      ['A minor', [[57, 60, 64], [53, 57, 60], [52, 56, 59], [57, 60, 64]]],
      ['F# major', [[54, 58, 61], [59, 63, 66], [61, 65, 68], [54, 58, 61]]],
      ['C# minor', [[49, 52, 56], [57, 61, 64], [56, 60, 63], [49, 52, 56]]],
    ] as const) {
      const rate = 48000;
      const x = new Float32Array(rate * 16);
      for (let i = 0; i < x.length; i++) {
        const t = i / rate;
        const bar = chords[Math.floor(t / 2) % 4];
        const beat = t % 0.5;
        for (const n of [...bar, bar[0] - 12]) {
          const f = 440 * 2 ** ((n - 69) / 12);
          for (let h = 1; h < 6; h++) x[i] += (0.05 / h) * Math.sin(2 * Math.PI * f * h * t);
        }
        x[i] += 0.5 * Math.exp(-beat * 18) * Math.sin(2 * Math.PI * 55 * beat) + 0.02 * (Math.random() - 0.5);
      }
      const began = performance.now();
      const got = api.findKey(x, rate);
      check(`key ${key}`, got === key, { got, ms: Math.round(performance.now() - began) });
    }

    // The stand-in for canvas filters has to look like the real thing.
    if ('filter' in OffscreenCanvasRenderingContext2D.prototype) {
      const make = () => new OffscreenCanvas(180, 320).getContext('2d', { willReadFrequently: true })!;
      const [pic, a, b, c] = [make(), make(), make(), make()];
      for (let i = 0; i < 60; i++) {
        pic.fillStyle = `hsl(${i * 47} ${30 + (i % 5) * 15}% ${10 + (i % 9) * 10}%)`;
        pic.fillRect((i % 6) * 30, Math.floor(i / 6) * 32, 30, 32);
      }
      const off: Record<string, number[]> = {};
      for (const css of [
        'contrast(1.08) saturate(0.85) sepia(0.22) brightness(1.03)',
        'grayscale(1) contrast(1.2)',
        'saturate(1.35) contrast(0.95) brightness(1.05) blur(1px)',
        'saturate(2.4) contrast(1.25) hue-rotate(35deg)',
        'brightness(0.9) contrast(1.5) blur(6px)',
        'brightness(1.200) contrast(0.900) saturate(1.300) sepia(0.225) saturate(1.125)',
        'hue-rotate(-13.0deg) saturate(1.060)',
      ]) {
        a.filter = css;
        a.drawImage(pic.canvas, 0, 0);
        a.filter = 'none';
        b.drawImage(pic.canvas, 0, 0);
        shade(b, css);
        c.drawImage(pic.canvas, 0, 0);
        byHand(c, css);
        const [p, ...others] = [a, b, c].map((v) => v.getImageData(20, 20, 140, 280).data);
        off[css] = others.map((q) => +((p.reduce((sum, v, i) => sum + Math.abs(v - q[i]), 0) / p.length) * (4 / 3)).toFixed(2));
      }
      check('filter stand-in matches', Math.max(...Object.values(off).flat()) < 3, off);
    }
    check('no key in noise or silence', api.findKey(new Float32Array(48000 * 4), 48000) === '');
    check(
      'key follows the speed',
      shiftKey('F minor', 0.8) === 'C# minor' && shiftKey('A major', 1) === 'A major',
      shiftKey('F minor', 0.8),
    );
    check(
      'knows a newer version',
      newer('v2.1.1', '2.1.0') &&
        newer('v2.10.0', '2.9.9') &&
        newer('v3.0.0', '2.9.9') &&
        !newer('v2.1.0', '2.1.0') &&
        !newer('v2.0.9', '2.1.0') &&
        !newer('v2.9.9', '2.10.0') &&
        !newer('beta', '2.1.0'),
    );
    if (location.search.includes('=tempo')) return;

    {
      const c = new OffscreenCanvas(1280, 480);
      const x = c.getContext('2d')!;
      const target = new BufferTarget();
      const out = new Output({ format: new Mp4OutputFormat(), target });
      const src = new CanvasSource(c, { codec: 'avc', bitrate: 10e6 });
      out.addVideoTrack(src, { frameRate: 60 });
      await out.start();
      const truth = (t: number) => (t < 0.5 ? 200 : t < 4 ? 200 + (t - 0.5) * 260 : 200 + (t - 4) * 260);
      for (let i = 0; i < 420; i++) {
        const t = i / 60;
        const page = t < 4 ? 0 : 1;
        x.fillStyle = '#34444e';
        x.fillRect(0, 0, 1280, 480);
        for (let k = 0; k < 90; k++) {
          x.fillStyle = `hsl(${(k * 47 + page * 90) % 360} 45% 45%)`;
          x.fillRect((k * 173 + page * 61) % 1240, ((k * 7) % 12) * 40 + 4, 60 + (k % 5) * 14, 32);
        }
        x.fillStyle = t % 0.5 < 0.25 ? '#fff' : '#333';
        x.fillRect(120, 40, 40, 160);
        if (t >= 0.5) {
          x.fillStyle = 'rgba(150,220,60,.25)';
          x.fillRect(truth(t) - 8, 0, 8, 480);
          x.fillStyle = '#a5e83c';
          x.fillRect(truth(t), 0, 2, 480);
        }
        await src.add(t, 1 / 60);
      }
      await out.finalize();
      const blob = new Blob([target.buffer!]);
      const track = (await api.inputFor(blob).getPrimaryVideoTrack())!;
      const began = performance.now();
      const line = await api.trackPlayhead(track, 7);
      const errs = line
        .map((v, i) => Math.abs(v * 1280 - truth(i / LINE_FPS) - 1))
        .filter((_, i) => Math.abs(i / LINE_FPS - 4) > 0.1 && i / LINE_FPS > 0.6);
      check('playhead found within 2 px', Math.max(...errs) < 2, {
        worst: Math.max(...errs),
        ms: Math.round(performance.now() - began),
      });

      const buffer = new AudioBuffer({ length: 48000 * 7, numberOfChannels: 2, sampleRate: 48000 });
      const samples = new Float32Array(48000 * 7);
      const edit: EditState = {
        ...api.freshEdit(7),
        start: 1,
        end: 3.4,
        brand: '',
        line,
        linePos: 0.35,
        fps: 30,
      };
      const reel = await api.renderReel({
        blob,
        own: null,
        buffer,
        audio: { samples, rate: 48000, ...api.pickSound(samples, 48000) },
        edit,
        art: null,
        strip: { x: 0.1, w: 270 / 1280 },
        voice: null,
      });
      const p = new OffscreenCanvas(1080, 1);
      const px = p.getContext('2d', { willReadFrequently: true })!;
      const seen: number[] = [];
      const reelTrack = (await api.inputFor(new Blob([reel])).getPrimaryVideoTrack())!;
      for await (const f of new CanvasSink(reelTrack).canvases()) {
        px.drawImage(f.canvas, 0, 0, 1080, 6, 0, 0, 1080, 1);
        const d = px.getImageData(0, 0, 1080, 1).data;
        let s = 0;
        let n = 0;
        for (let i = 0; i < 1080; i++) {
          if (d[i * 4 + 1] > 140 && d[i * 4 + 2] < 120) {
            s += i;
            n++;
          }
        }
        if (n) seen.push(s / n);
      }
      check(
        'locked playhead stands still in the reel',
        seen.length > 60 && Math.max(...seen) - Math.min(...seen) < 9 && Math.abs(seen[9] - 378) < 12,
        { frames: seen.length, from: Math.min(...seen), to: Math.max(...seen) },
      );
    }
    if (location.search.includes('=line')) return;

    check('H.264 encoder', await canEncodeVideo('avc', { width: 1080, height: 1920, bitrate: 12e6 }));
    check('AAC encoder', await canEncodeAudio('aac', { numberOfChannels: 2, sampleRate: 48000, bitrate: 192e3 }));

    const info = await api.openStream();
    check('screen and system sound open', info, info);
    const take = await daw.native.record('slice', null);
    await wait(2000);
    await take.output.finalize();

    const parts = await daw.native.record('slice', null);
    const spans: RecordingPart[] = [];
    for (let i = 0, from = 0; i < 3; i++) {
      await wait(700);
      const to = Number(await parts.pause());
      spans.push({ from, to });
      from = to;
      if (i < 2) {
        await wait(600);
        await parts.resume();
      }
    }
    const total = await parts.output.finalize();
    const whole = await onsets(parts.output.target.buffer!, api, [0.4, 0.4]);
    const wavLength = async (id: string) => {
      const opened = (await daw.call('reel-open', id)) as { sound: Uint8Array };
      const b = opened.sound;
      const d = new DataView(b.buffer, b.byteOffset);
      return d.getUint32(40, true) / d.getUint32(28, true);
    };
    const pid = (await daw.call('reel-create', parts.output.target.buffer!, { duration: total })) as string;
    check(
      'pauses are left out',
      total > 2 &&
        total < 2.7 &&
        Math.abs(whole.duration - total) < 0.05 &&
        Math.abs((await wavLength(pid)) - total) < 0.018,
      { total, video: whole.duration, sound: await wavLength(pid), spans },
    );
    const joined = await onsets(await api.joinParts(pid, [spans[0], spans[2]], api.inputFor), api, [0.4, 0.4]);
    const want2 = total - (spans[1].to - spans[1].from);
    check(
      'an undone part is cut out',
      Math.abs(joined.duration - want2) < 0.05 &&
        Math.abs((await wavLength(pid)) - want2) < 0.03 &&
        joined.width === whole.width,
      { want: want2, video: joined.duration, sound: await wavLength(pid) },
    );
    const screen = await daw.native.record('full', null);
    await wait(1200);
    check(
      'whole screen saves a file',
      (await screen.output.finalize()) > 1 && /^screen-.*\.mp4$/.test(screen.id),
      screen.id,
    );
    api.closeStream();

    const real = await onsets(take.output.target.buffer!, api, [0.4, 0.4]);
    const createdTakeId = (await daw.call('reel-create', take.output.target.buffer!, {
      duration: real.duration,
    })) as string;
    const { clip: mp4, sound } = (await daw.call('reel-open', createdTakeId)) as {
      clip: Uint8Array;
      sound: Uint8Array;
    };
    const wav = new DataView(sound.buffer, sound.byteOffset);
    const seconds = wav.getUint32(40, true) / wav.getUint32(28, true);
    check(
      'native recording is 9:16 at 60 fps',
      Math.abs(real.width / real.height - 9 / 16) < 0.01 &&
        Math.abs(real.frames / 60 - real.duration) < 0.08 &&
        Math.abs(real.duration - 2) < 0.5,
      { ...real, bytes: mp4.length },
    );
    check(
      'native sound is 32-bit float and as long as the picture',
      wav.getUint16(20, true) === 3 && wav.getUint16(34, true) === 32 && Math.abs(seconds - real.duration) < 0.05,
      { seconds, rate: wav.getUint32(24, true) },
    );

    const clip = await makeClip();
    const r = await onsets(clip, api, [0.45, 0.1]);
    check('test clip size', r.width === 404 && r.height === 720, `${r.width}x${r.height}`);
    check('test clip length', Math.abs(r.duration - 4.2) < 0.4, r.duration);
    check('test clip frame rate', r.frames / r.duration > 50, r.frames / r.duration);
    check('test clip sync under 40 ms', worstOffset(r) < 40, {
      ms: worstOffset(r),
      beeps: r.beeps.length,
      flashes: r.flashes,
      at: r.beeps,
    });

    const { buffer, audio } = await api.decodeAudio(clip);
    const blob = new Blob([clip]);
    const base: EditState = { ...api.freshEdit(r.duration), start: 0.9, end: 2.5, brand: '' };
    const text: TextLayer = {
      text: 'sound on for this one please',
      style: 'Outline',
      color: '#ffffff',
      size: 84,
      y: 0.6,
      from: 0,
      to: null,
    };
    const artCanvas = new OffscreenCanvas(300, 200);
    const ax = artCanvas.getContext('2d')!;
    ax.fillStyle = '#36c';
    ax.fillRect(0, 0, 300, 200);
    ax.fillStyle = '#fc3';
    ax.fillRect(100, 50, 100, 100);
    const artBmp = await createImageBitmap(artCanvas);

    const free = [...VIZ, 'own', 'Pixel', 'Glitch', 'Neon', 'whole'];
    const cases: Array<[string, Partial<EditState>]> = [
      ['plain', {}],
      ['text', { texts: [text] }],
      ['own', { bg: 'own', start: 0, end: r.duration }],
      ['slowed', { speed: 0.8, reverb: 0.4 }],
      ['sped', { speed: 1.15, fps: 30 }],
      ['square', { format: '1:1' }],
      ['portrait', { format: '4:5' }],
      ['whole', { format: '16:9', fit: 'whole' }],
      [
        'extras',
        {
          move: 'Zoom',
          bar: true,
          wave: true,
          brand: '@dawreel',
          normalize: true,
          texts: MOVES.map((move, i) => ({ ...text, move, size: 50, y: 0.4 + i * 0.1 })),
        },
      ],
      ...VIZ.map(
        (viz, i): [string, Partial<EditState>] => [
          viz,
          {
            bg: 'visual',
            viz,
            title: i % 3 ? 'Night Drive' : '',
            artist: 'DawReel',
            key: 'F minor',
            bpm: 126,
            format: (Object.keys(FORMATS) as Array<EditState['format']>)[i % 4],
          },
        ],
      ),
      ['Adjust and stacked beats', { moves: ['Zoom', 'Shake', 'Flash'], motion: 1, adjust: { brightness: 1.15, contrast: 1.1, saturation: 1.2, warmth: 0.5, fade: 0.2, vignette: 0.4 } }],
      ...LOOKS.slice(1).map((look): [string, Partial<EditState>] => [look, { look, glow: look === 'Leak' ? 1 : 0 }]),
    ];

    const shortClip = new File(
      [
        await api.renderReel({
          blob,
          own: null,
          buffer,
          audio,
          edit: base,
          art: null,
          strip: null,
          voice: null,
        }),
      ],
      'short.mp4',
      { type: 'video/mp4' },
    );

    const queue = [...cases];
    const worker = async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const [name, change] = next;
        const edit: EditState = { ...base, ...change };
        const began = performance.now();
        const bytes = await api.renderReel({
          blob,
          own: shortClip,
          buffer,
          audio,
          edit,
          art: ['Ring', 'Vinyl', 'Card'].includes(name) ? artBmp : null,
          strip: null,
          voice: null,
        });
        const o = await onsets(bytes, api, [0.45, 0.1]);
        const want = (edit.end - edit.start) / edit.speed;
        const [w, h] = FORMATS[edit.format];
        const id = (await daw.call('reel-create', clip, { duration: r.duration, thumb: '' })) as string;
        const file = await daw.call('reel-export', id, bytes);
        check(
          `export ${name}`,
          o.width === w &&
            o.height === h &&
            Math.abs(o.duration - want) < 0.1 &&
            Math.abs(o.frames - want * edit.fps) <= 1 &&
            (free.includes(name) || worstOffset(o) < 40),
          {
            ms: Math.round(worstOffset(o)),
            frames: o.frames,
            duration: o.duration,
            speed: `${(want / ((performance.now() - began) / 1000)).toFixed(2)}x`,
            file,
          },
        );
      }
    };
    await Promise.all([worker(), worker(), worker()]);
  } catch (e) {
    check('no exception', false, `${(e as Error).stack || e}`);
  } finally {
    daw.send('selftest-done', { ok: checks.every((k) => k.ok), checks });
  }
}
