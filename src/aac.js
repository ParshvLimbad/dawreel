// The Mac app lets macOS encode the sound of an export: Safari's engine only learned to in version 26.
import { CustomAudioEncoder, EncodedPacket, registerEncoder } from '../node_modules/mediabunny/dist/bundles/mediabunny.min.mjs';

const RATES = [96000, 88200, 64000, 48000, 44100, 32000];
const RUN_UP = 2112; // silence Apple's encoder puts first; it gets a time before the start, so every player skips it

class MacAac extends CustomAudioEncoder {
  static supports(codec, config) { return codec === 'aac' && config.numberOfChannels === 2 && RATES.includes(config.sampleRate); }
  init() { this.parts = []; this.at = null; }
  encode(sample) {
    this.at ??= sample.timestamp;
    const x = new Float32Array(sample.numberOfFrames * 2);
    sample.copyTo(x, { planeIndex: 0, format: 'f32' });
    this.parts.push(x);
  }
  async flush() {
    if (!this.parts.length) return;
    const rate = this.config.sampleRate, all = new Float32Array(this.parts.reduce((n, p) => n + p.length, 0));
    let to = 0;
    for (const p of this.parts) { all.set(p, to); to += p.length; }
    this.parts = [];
    const frames = all.length / 2, bytes = new Uint8Array(await window.daw.aac(all, rate)), sizes = new DataView(bytes.buffer), index = RATES.indexOf(rate);
    const about = (2 << 11) | (index << 7) | (2 << 3); // AAC-LC, sample rate, stereo
    const meta = { decoderConfig: { codec: 'mp4a.40.2', numberOfChannels: 2, sampleRate: rate, description: new Uint8Array([about >> 8, about & 255]) } };
    for (let from = 0, n = 0; from < bytes.length && n * 1024 - RUN_UP < frames; n++) {
      const size = sizes.getUint32(from, true);
      this.onPacket(new EncodedPacket(bytes.slice(from + 4, from + 4 + size), 'key', this.at + (n * 1024 - RUN_UP) / rate, 1024 / rate), n ? undefined : meta);
      from += 4 + size;
    }
  }
  close() { this.parts = []; }
}

if (window.daw.mac) registerEncoder(MacAac);
