const { contextBridge, ipcRenderer } = require('electron');

const calls = ['reel-create', 'reel-list', 'reel-open', 'reel-save-edit', 'reel-export', 'reel-show', 'reel-cover', 'reel-trash', 'region-get',
  'displays', 'display-set', 'overlay-show', 'recording', 'editor-mode', 'win-min', 'win-close', 'start-capture'];
const events = ['region', 'toggle-record', 'save-replay', 'overlay-layout', 'recording'];
const sends = ['overlay-hot', 'overlay-drag', 'selftest-done'];

contextBridge.exposeInMainWorld('daw', {
  call: (name, ...args) => (calls.includes(name) ? ipcRenderer.invoke(name, ...args) : Promise.reject(new Error('Unknown call'))),
  send: (name, arg) => { if (sends.includes(name)) ipcRenderer.send(name, arg); },
  on: (name, fn) => { if (events.includes(name)) ipcRenderer.on(name, (_e, v) => fn(v)); },
});
