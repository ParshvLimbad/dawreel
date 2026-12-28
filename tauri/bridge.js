// Gives the shared page the same `daw` object the Electron preload does, backed by Rust.
(() => {
  const { invoke } = window.__TAURI_INTERNALS__;
  const listeners = {}, takes = new WeakMap();
  const json = (name, ...args) => invoke('daw', { name, args });
  const read = async (id, file) => new Uint8Array(await invoke('read_reel', { id, file }));
  const save = (name, id, bytes) => invoke('save_file', new Uint8Array(bytes), { headers: { name, id } });
  window.__dawEmit = (name, v) => (listeners[name] || []).forEach((fn) => fn(v));

  const calls = {
    'start-capture': () => window.__startCapture(),
    'reel-create': async (bytes, meta) => {
      const id = takes.get(bytes) || await json('reel-new');
      if (!takes.has(bytes)) await save('clip.mp4', id, bytes);
      await json('reel-finish', id, { created: Date.now(), duration: meta.duration, thumb: meta.thumb || '', edit: meta.edit || null, strip: meta.strip || null, output: null });
      return id;
    },
    'reel-open': async (id) => ({ project: await json('reel-project', id), clip: await read(id, 'clip.mp4'), sound: await read(id, 'sound.wav').catch(() => null) }),
    'reel-export': (id, bytes) => save('reel', id, bytes),
    'reel-cover': (id, bytes) => save('cover', id, bytes),
    'reel-trash': async (id) => confirm('Move this recording to the Recycle Bin?\n\nReels you already exported to your Videos folder are kept.') && json('reel-trash', id),
  };

  let painting = 0, db = -120, failed = '';
  const native = {
    open: () => json('cap-open'),
    close: () => json('cap-close'),
    get error() { return failed; },
    // Latest picture (about 15 a second) of the frame area into the canvas; returns the sound level in dB.
    paint(canvas) {
      if (performance.now() > painting && canvas.offsetParent) {
        painting = Infinity;
        if (canvas.width !== 180) { canvas.width = 180; canvas.height = 320; } // PREVIEW in capture.rs
        invoke('live').then((data) => {
          if (data.byteLength < 8) return;
          db = new DataView(data).getFloat32(0, true);
          canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(data, 4), canvas.width, canvas.height), 0, 0);
          failed = '';
        }).catch((e) => { failed = String(e); }).finally(() => { painting = performance.now() + 50; });
      }
      return db;
    },
    // Same shape as a Mediabunny job in app.js, but Rust writes the files.
    async record(wide, region) {
      const id = await json('rec-start', wide);
      const target = { buffer: null };
      return {
        strip: wide ? { x: region.x, w: region.w } : null, at: performance.now(), error: null,
        output: {
          target,
          cancel: () => json('rec-cancel', id),
          finalize: async () => { await json('rec-stop', id); target.buffer = (await read(id, 'clip.mp4')).buffer; takes.set(target.buffer, id); },
        },
      };
    },
  };

  window.daw = {
    native,
    call: (name, ...args) => (calls[name] ? calls[name](...args) : json(name, ...args)),
    send: (name, arg) => { json(name, arg ?? null); },
    on: (name, fn) => { (listeners[name] ||= []).push(fn); },
  };
})();
