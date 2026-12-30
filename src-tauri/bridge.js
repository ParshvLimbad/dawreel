// Gives the shared page its `daw` object: every call goes to Rust.
(() => {
  const mac = window.__MAC;
  const { invoke } = window.__TAURI_INTERNALS__;
  const listeners = {}, takes = new WeakMap();
  const json = (name, ...args) => invoke('daw', { name, args });
  const read = async (id, file) => new Uint8Array(await invoke('read_reel', { id, file }));
  const save = (name, id, bytes) => invoke('save_file', new Uint8Array(bytes), { headers: { name, id } });
  window.__dawEmit = (name, v) => (listeners[name] || []).forEach((fn) => fn(v));

  const calls = {
    'start-capture': () => window.__startCapture(),
    'reel-create': async (bytes, meta) => {
      const id = meta.id || takes.get(bytes) || await json('reel-new'); // a recording already has its folder
      if (!meta.id && !takes.has(bytes)) await save('clip.mp4', id, bytes);
      await json('reel-finish', id, { created: Date.now(), duration: meta.duration, thumb: meta.thumb || '', edit: meta.edit || null, strip: meta.strip || null, cuts: meta.cuts || null, output: null });
      return id;
    },
    'reel-open': async (id) => ({ project: await json('reel-project', id), clip: await read(id, 'clip.mp4'), sound: await read(id, 'sound.wav').catch(() => null), voice: await read(id, 'voice.wav').catch(() => null) }),
    'reel-write': (id, name, bytes) => save(name, id, bytes),
    'reel-export': (id, bytes) => save('reel', id, bytes),
    'reel-cover': (id, bytes) => save('cover', id, bytes),
    'reel-trash': async (id) => await sure('Move this recording to the Recycle Bin?\n\nReels you already exported to your Videos folder are kept.') && json('reel-trash', id),
  };

  // Mac names for things. Every text the page shows goes through this.
  const words = (t) => (!mac ? t : t.replace(/Videos\\DawReel/g, 'Movies/DawReel').replace(/Videos folder/g, 'Movies folder').replace(/Recycle Bin/g, 'Trash').replace(/this PC/g, 'this Mac').replace(/If Windows asks/g, 'If macOS asks').replace(/Ctrl\+Shift\+F(\d+)/g, 'Control+Shift+fn+F$1').replace(/Ctrl\+/g, 'Cmd+').replace(/File Explorer/g, 'Finder'));
  // The Mac web view has no built-in message boxes.
  const say = (text, buttons) => new Promise((done) => {
    const box = document.createElement('dialog'), p = document.createElement('p'), row = document.createElement('div');
    p.textContent = words(text); p.style.whiteSpace = 'pre-wrap'; row.className = 'row';
    for (const [label, value] of buttons) { const b = document.createElement('button'); b.textContent = label; b.className = 'grow'; b.onclick = () => { box.close(); done(value); }; row.append(b); }
    box.oncancel = () => done(false); box.onclose = () => box.remove();
    box.append(p, row); document.body.append(box); box.showModal();
  });
  const sure = async (text) => (mac ? say(text, [['Cancel', false], ['Move to Trash', true]]) : confirm(text));
  if (mac) window.alert = (text) => { say(String(text), [['OK', true]]); };

  let painting = 0, levels = { sound: -120, mic: -120 }, failed = '';
  const native = {
    open: (how) => json('cap-open', how),
    close: () => json('cap-close'),
    get error() { return failed; },
    // Puts the latest picture into the canvas if there is a new one; returns the sound levels in dB.
    paint(canvas) {
      if (performance.now() > painting && canvas.offsetParent) {
        painting = Infinity;
        invoke('live').then((data) => {
          if (data.byteLength < 16) return;
          const head = new DataView(data), w = head.getUint32(8, true), h = head.getUint32(12, true);
          levels = { sound: head.getFloat32(0, true), mic: head.getFloat32(4, true) };
          failed = '';
          if (!w || data.byteLength !== 16 + w * h * 4) return; // no new picture
          if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
          canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(data, 16), w, h), 0, 0);
        }).catch((e) => { failed = String(e); }).finally(() => { painting = performance.now() + 90; });
      }
      return levels;
    },
    // Same shape as a Mediabunny job in app.js, but Rust writes the files. kind: slice, wide or full.
    async record(kind, region) {
      const id = await json('rec-start', kind);
      const target = { buffer: null };
      return {
        id, strip: kind === 'wide' ? { x: region.x, w: region.w } : null, at: performance.now(), error: null,
        pause: () => json('rec-pause', id),
        resume: () => json('rec-resume', id),
        output: {
          target,
          cancel: () => json('rec-cancel', id),
          finalize: async () => {
            const seconds = await json('rec-stop', id);
            if (kind !== 'full') { target.buffer = (await read(id, 'clip.mp4')).buffer; takes.set(target.buffer, id); }
            return seconds;
          },
        },
      };
    },
  };

  window.daw = {
    mac, words,
    aac: (x, rate, bits) => invoke('aac', new Uint8Array(x.buffer), { headers: { rate: String(rate), bits: String(bits) } }),
    native,
    call: (name, ...args) => (calls[name] ? calls[name](...args) : json(name, ...args)),
    send: (name, arg) => { json(name, arg ?? null); },
    on: (name, fn) => { (listeners[name] ||= []).push(fn); },
  };
})();
