const { app, BrowserWindow, ipcMain, desktopCapturer, session, screen, protocol, net, shell, globalShortcut, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const { pathToFileURL } = require('url');

// --selftest runs everything, --selftest=tempo or =line only the quick analysis checks.
const testArg = process.argv.find((a) => a.startsWith('--selftest'));
const SELFTEST = !!testArg;
// --visible lets other screen recorders see our windows (they are hidden from capture by default).
const VISIBLE = process.argv.includes('--visible');
const HOTKEY = 'Control+Shift+F9';
const REPLAY_HOTKEY = 'Control+Shift+F10';
const PANEL = { width: 400, height: 760 };
const EDITOR = { width: 1060, height: 840 };
const EDGE = 6; // frame line thickness, always drawn outside the recorded area
const BAR = 34; // handle strip under the frame

if (SELFTEST) app.setPath('userData', path.join(app.getPath('temp'), 'dawreel-selftest-' + process.pid));
else if (!app.requestSingleInstanceLock()) app.quit();

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

let panel, overlay, region, displayId;
let recording = false;

const root = path.join(__dirname, '..');
const reelsDir = () => path.join(app.getPath('userData'), 'reels');
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');

/* ---------- capture region (DIP, 9:16) ---------- */

function currentDisplay() {
  return screen.getAllDisplays().find((d) => d.id === displayId) || screen.getPrimaryDisplay();
}

function clampRegion(r) {
  const b = currentDisplay().bounds;
  const h = Math.round(Math.max(240, Math.min(r.height, b.height, (b.width * 16) / 9)));
  const w = Math.round((h * 9) / 16);
  return {
    x: Math.round(Math.max(b.x, Math.min(r.x, b.x + b.width - w))),
    y: Math.round(Math.max(b.y, Math.min(r.y, b.y + b.height - h))),
    width: w,
    height: h,
  };
}

function loadRegion() {
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch {}
  displayId = saved.displayId;
  const wa = currentDisplay().workArea;
  const h = Math.round(wa.height * 0.8);
  region = clampRegion(saved.region || { x: wa.x + Math.round(wa.width * 0.2), y: wa.y + Math.round(wa.height * 0.1), height: h });
}

function saveRegion() {
  fs.mkdirSync(app.getPath('userData'), { recursive: true });
  fs.writeFileSync(settingsFile(), JSON.stringify({ region, displayId: currentDisplay().id }));
}

// Region relative to its display, as fractions, so the renderer can crop at physical resolution.
function regionInfo() {
  const b = currentDisplay().bounds;
  return {
    x: (region.x - b.x) / b.width,
    y: (region.y - b.y) / b.height,
    w: region.width / b.width,
    h: region.height / b.height,
    displayId: currentDisplay().id,
  };
}

function overlayBounds() {
  const b = currentDisplay().bounds;
  const below = region.y + region.height + EDGE + BAR <= b.y + b.height;
  return {
    below,
    rect: {
      x: region.x - EDGE,
      y: region.y - EDGE - (below ? 0 : BAR),
      width: region.width + EDGE * 2,
      height: region.height + EDGE * 2 + BAR,
    },
  };
}

function placeOverlay() {
  if (!overlay || overlay.isDestroyed()) return;
  const { rect, below } = overlayBounds();
  overlay.setBounds(rect);
  overlay.webContents.send('overlay-layout', { below, edge: EDGE, bar: BAR });
  if (panel && !panel.isDestroyed()) panel.webContents.send('region', regionInfo());
}

/* ---------- windows ---------- */

const webPreferences = () => ({
  preload: path.join(__dirname, 'preload.js'),
  contextIsolation: true,
  sandbox: true,
  backgroundThrottling: false,
});

function lockDown(win) {
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  if (!VISIBLE) win.setContentProtection(true);
}

// The default always-on-top level drops behind a focused DAW on Windows; this one does not.
function floatPanel(on) {
  if (on) panel.setAlwaysOnTop(true, 'screen-saver'); else panel.setAlwaysOnTop(false);
}

function createWindows() {
  const wa = screen.getPrimaryDisplay().workArea;
  panel = new BrowserWindow({
    ...PANEL,
    x: wa.x + wa.width - PANEL.width - 24,
    y: wa.y + Math.max(0, Math.round((wa.height - PANEL.height) / 2)),
    frame: false,
    resizable: false,
    maximizable: false,
    show: !SELFTEST,
    alwaysOnTop: true,
    backgroundColor: '#10130f',
    title: 'DawReel',
    webPreferences: webPreferences(),
  });
  lockDown(panel);
  floatPanel(true);
  panel.loadURL('app://dawreel/src/index.html' + (SELFTEST ? '?' + testArg.slice(2) : ''));
  panel.on('closed', () => app.quit());

  if (SELFTEST) return;
  overlay = new BrowserWindow({
    ...overlayBounds().rect,
    frame: false,
    transparent: true,
    resizable: false,
    skipTaskbar: true,
    focusable: false,
    hasShadow: false,
    alwaysOnTop: true,
    enableLargerThanScreen: true,
    title: 'DawReel frame',
    webPreferences: webPreferences(),
  });
  lockDown(overlay);
  overlay.setAlwaysOnTop(true, 'screen-saver');
  overlay.setIgnoreMouseEvents(true, { forward: true });
  overlay.loadURL('app://dawreel/src/overlay.html');
  overlay.webContents.on('did-finish-load', placeOverlay);
}

/* ---------- reels on disk ---------- */

function reelPath(id, ...rest) {
  if (!/^\d{8}-\d{6}(-\d+)?$/.test(id)) throw new Error('Bad reel id');
  return path.join(reelsDir(), id, ...rest);
}

function newId() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const base = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  let id = base;
  for (let n = 1; fs.existsSync(reelPath(id)); n++) id = `${base}-${n}`;
  return id;
}

async function readProject(id) {
  return JSON.parse(await fsp.readFile(reelPath(id, 'project.json'), 'utf8'));
}

async function writeProject(id, project) {
  const file = reelPath(id, 'project.json');
  await fsp.writeFile(file + '.tmp', JSON.stringify(project));
  await fsp.rename(file + '.tmp', file);
}

const handlers = {
  async 'reel-create'(bytes, meta) {
    const id = newId();
    await fsp.mkdir(reelPath(id), { recursive: true });
    await fsp.writeFile(reelPath(id, 'clip.mp4'), Buffer.from(bytes));
    await writeProject(id, { created: Date.now(), duration: Number(meta.duration), thumb: String(meta.thumb || ''), edit: meta.edit || null, strip: meta.strip || null, output: null });
    return id;
  },
  async 'reel-list'() {
    let ids = [];
    try { ids = await fsp.readdir(reelsDir()); } catch {}
    const out = [];
    for (const id of ids.sort().reverse()) {
      try {
        const p = await readProject(id);
        out.push({ id, created: p.created, duration: p.duration, thumb: p.thumb, output: p.output && fs.existsSync(p.output) ? p.output : null });
      } catch {}
    }
    return out;
  },
  async 'reel-open'(id) {
    return { project: await readProject(id), clip: await fsp.readFile(reelPath(id, 'clip.mp4')) };
  },
  async 'reel-save-edit'(id, edit) {
    const p = await readProject(id);
    p.edit = edit;
    await writeProject(id, p);
  },
  async 'reel-export'(id, bytes) {
    const dir = path.join(SELFTEST ? app.getPath('userData') : app.getPath('videos'), 'DawReel');
    await fsp.mkdir(dir, { recursive: true });
    const p = await readProject(id);
    let file = path.join(dir, `reel-${id}.mp4`);
    for (let n = 2; fs.existsSync(file); n++) file = path.join(dir, `reel-${id}-v${n}.mp4`);
    await fsp.writeFile(file, Buffer.from(bytes));
    p.output = file;
    await writeProject(id, p);
    return file;
  },
  async 'reel-cover'(id, bytes) {
    const dir = path.join(SELFTEST ? app.getPath('userData') : app.getPath('videos'), 'DawReel');
    await fsp.mkdir(dir, { recursive: true });
    let file = path.join(dir, `cover-${id}.png`);
    for (let n = 2; fs.existsSync(file); n++) file = path.join(dir, `cover-${id}-v${n}.png`);
    await fsp.writeFile(file, Buffer.from(bytes));
    return file;
  },
  async 'reel-show'(id) {
    const p = await readProject(id);
    if (p.output) shell.showItemInFolder(p.output);
  },
  async 'reel-trash'(id) {
    const { response } = await dialog.showMessageBox(panel, {
      type: 'question', buttons: ['Move to Recycle Bin', 'Cancel'], defaultId: 1, cancelId: 1,
      message: 'Remove this recording?', detail: 'Reels you already exported to your Videos folder are kept.',
    });
    if (response !== 0) return false;
    await shell.trashItem(reelPath(id));
    return true;
  },
  'region-get': () => regionInfo(),
  'displays'() {
    return screen.getAllDisplays().map((d, i) => ({ id: d.id, label: `${i + 1}: ${d.size.width}×${d.size.height}`, current: d.id === currentDisplay().id }));
  },
  'display-set'(id) {
    const from = currentDisplay().bounds;
    displayId = id;
    const to = currentDisplay().bounds;
    region = clampRegion({ x: to.x + region.x - from.x, y: to.y + region.y - from.y, height: region.height });
    saveRegion();
    placeOverlay();
  },
  'overlay-show'(on) {
    if (!overlay) return;
    if (on) overlay.showInactive(); else overlay.hide();
  },
  'recording'(state) {
    recording = !!state;
    if (overlay) overlay.webContents.send('recording', state);
  },
  'editor-mode'(on) {
    const size = on ? EDITOR : PANEL;
    const wa = screen.getDisplayMatching(panel.getBounds()).workArea;
    const width = Math.min(size.width, wa.width), height = Math.min(size.height, wa.height);
    const old = panel.getBounds();
    const x = Math.max(wa.x, Math.min(old.x + old.width - width, wa.x + wa.width - width));
    const y = Math.max(wa.y, Math.min(old.y, wa.y + wa.height - height));
    panel.setBounds({ x, y, width, height });
    floatPanel(!on);
    if (on) { panel.show(); panel.moveTop(); panel.focus(); }
  },
  'win-min': () => panel.minimize(),
  'win-close': () => panel.close(),
};

/* ---------- frame dragging, driven from the overlay ---------- */

let drag = null;
function startDrag(mode) {
  stopDrag();
  if (recording) return;
  const start = screen.getCursorScreenPoint();
  const from = { ...region };
  drag = setInterval(() => {
    const p = screen.getCursorScreenPoint();
    const dx = p.x - start.x, dy = p.y - start.y;
    if (mode === 'move') region = clampRegion({ x: from.x + dx, y: from.y + dy, height: from.height });
    else region = clampRegion({ x: from.x, y: from.y, height: from.height + Math.max(dy, (dx * 16) / 9) });
    placeOverlay();
  }, 16);
}
function stopDrag() {
  if (!drag) return;
  clearInterval(drag);
  drag = null;
  saveRegion();
}

/* ---------- app ---------- */

app.whenReady().then(() => {
  loadRegion();

  protocol.handle('app', (req) => {
    const file = path.normalize(path.join(root, decodeURIComponent(new URL(req.url).pathname)));
    const allowed = [path.join(root, 'src'), path.join(root, 'node_modules', 'mediabunny')];
    if (!allowed.some((d) => file.startsWith(d + path.sep))) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(file).toString());
  });

  // The picker is replaced by the display the frame sits on, plus system ("loopback") audio.
  session.defaultSession.setDisplayMediaRequestHandler(async (_req, callback) => {
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
    const video = sources.find((s) => s.display_id === String(currentDisplay().id)) || sources[0];
    callback(video ? { video, audio: 'loopback' } : {});
  });
  session.defaultSession.setPermissionRequestHandler((_wc, perm, cb) => cb(perm === 'media' || perm === 'display-capture'));

  for (const [name, fn] of Object.entries(handlers)) ipcMain.handle(name, (_e, ...args) => fn(...args));
  // getDisplayMedia needs a user gesture; this lets the panel start its live preview on launch.
  ipcMain.handle('start-capture', () => panel.webContents.executeJavaScript('window.__startCapture()', true));
  ipcMain.on('overlay-hot', (_e, hot) => overlay && overlay.setIgnoreMouseEvents(!hot, { forward: true }));
  ipcMain.on('overlay-drag', (_e, mode) => (mode ? startDrag(mode) : stopDrag()));
  ipcMain.on('selftest-done', (_e, result) => {
    console.log(JSON.stringify(result, null, 2));
    app.exit(result.ok ? 0 : 1);
  });

  createWindows();
  if (!SELFTEST) globalShortcut.register(HOTKEY, () => panel.webContents.send('toggle-record'));
  if (!SELFTEST) globalShortcut.register(REPLAY_HOTKEY, () => panel.webContents.send('save-replay'));
  screen.on('display-metrics-changed', () => { region = clampRegion(region); placeOverlay(); });
  screen.on('display-removed', () => { region = clampRegion(region); placeOverlay(); });
});

app.on('second-instance', () => { if (panel) { panel.restore(); panel.focus(); } });
app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => globalShortcut.unregisterAll());
