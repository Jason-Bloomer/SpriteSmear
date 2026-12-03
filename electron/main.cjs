// Electron main process: window, a private app:// protocol for the UI files, native save dialogs and menu.
const { app, BrowserWindow, ipcMain, dialog, protocol, Menu, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const contextMenu = require('./context-menu.cjs');

const ROOT = path.join(__dirname, '..', 'src');
const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.png': 'image/png', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.json': 'application/json', '.ico': 'image/x-icon',
};

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);

let win = null;

// ---------------------------------------------------------------- files passed on launch
// Explorer's "Open in Sprite Smear" runs the .exe once per selected file. The first instance keeps running;
// later ones pass their file to it and exit, and files arriving close together are loaded as one set.
const OPENABLE = /\.(png|gif|jpe?g|webp|bmp|gpl|pal|hex|txt|json)$/i;
const MANAGE_FLAGS = ['--register-context-menu', '--unregister-context-menu'];
let pendingFiles = [];
let flushTimer = null;
let rendererReady = false;
// Launches from one multi-selection can arrive seconds apart (the portable .exe unpacks itself first),
// so files from the same folder arriving soon after the previous batch are added to it, not replacing it.
const JOIN_WINDOW_MS = 10000;
let lastBatch = { time: 0, dir: null };

function filesFromArgv(argv, cwd = process.cwd()) {
  const skip = app.isPackaged ? 1 : 2; // exe [, app path] …
  return argv.slice(skip)
    .filter(a => a && !a.startsWith('-'))
    .map(a => path.resolve(cwd, a))
    .filter(p => OPENABLE.test(p) && fsSync.existsSync(p) && fsSync.statSync(p).isFile());
}

function queueFiles(paths) {
  if (!paths.length) return;
  pendingFiles.push(...paths);
  clearTimeout(flushTimer);
  flushTimer = setTimeout(flushFiles, 400);
}

async function flushFiles() {
  if (!rendererReady || !win || !pendingFiles.length) return;
  const list = [...new Set(pendingFiles)];
  pendingFiles = [];
  const files = [];
  for (const p of list) {
    try { files.push({ name: path.basename(p), data: await fs.readFile(p) }); } catch (err) { console.error('cannot read', p, err.message); }
  }
  if (!files.length) return;
  const dir = path.dirname(list[0]).toLowerCase();
  const append = Date.now() - lastBatch.time < JOIN_WINDOW_MS && lastBatch.dir === dir;
  lastBatch = { time: Date.now(), dir };
  win.webContents.send('open-files', { files, append });
}

function focusWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

const managing = MANAGE_FLAGS.some(f => process.argv.includes(f));
const gotLock = managing || app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else if (!managing) {
  app.on('second-instance', (_e, argv, cwd) => { queueFiles(filesFromArgv(argv, cwd)); focusWindow(); });
  app.on('open-file', (e, p) => { e.preventDefault(); queueFiles([p]); }); // macOS Finder
  queueFiles(filesFromArgv(process.argv));
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 1000, minHeight: 640,
    backgroundColor: '#17161f', title: 'Sprite Smear', show: false,
    icon: path.join(ROOT, 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true, nodeIntegration: false, sandbox: true,
    },
  });
  win.once('ready-to-show', () => {
    win.show();
    contextMenu.onStartup(win).then(buildMenu);
  });
  win.webContents.on('did-finish-load', () => { rendererReady = true; flushFiles(); });
  win.loadURL('app://local/index.html');
  if (process.env.SPRITE_SMEAR_SHOT) runScreenshotScript(win, process.env.SPRITE_SMEAR_SHOT);
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
}

// Test hook (not used in normal runs): SPRITE_SMEAR_SHOT=script.json runs JS steps and saves screenshots, then quits.
function runScreenshotScript(w, file) {
  w.webContents.on('console-message', (_e, level, msg) => console.log('[renderer]', msg));
  w.webContents.once('did-finish-load', async () => {
    const steps = JSON.parse(require('node:fs').readFileSync(file, 'utf8'));
    for (const st of steps) {
      if (st.js) { try { await w.webContents.executeJavaScript(st.js); } catch (e) { console.log('step error', e.message); } }
      await new Promise(r => setTimeout(r, st.wait || 800));
      if (st.shot) { const img = await w.webContents.capturePage(); await fs.writeFile(st.shot, img.toPNG()); console.log('shot', st.shot); }
    }
    app.quit();
  });
}

function send(cmd) { if (win) win.webContents.send('menu', cmd); }

function buildMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'Open Sprites…', accelerator: 'CmdOrCtrl+O', click: () => send('open') },
        { label: 'Export…', accelerator: 'CmdOrCtrl+E', click: () => send('export') },
        { type: 'separator' },
        { label: 'Load Settings…', click: () => send('load-settings') },
        { label: 'Save Settings…', accelerator: 'CmdOrCtrl+S', click: () => send('save-settings') },
        ...(contextMenu.supported() ? [
          { type: 'separator' },
          {
            label: 'Show in Explorer Right-Click Menu', type: 'checkbox', checked: contextMenu.isEnabled(),
            toolTip: 'Adds "JAB GameDev Tools ▸ Open in Sprite Smear" when right-clicking image files',
            click: async () => { await contextMenu.toggle(win); buildMenu(); },
          },
        ] : []),
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { label: 'Play / Pause', accelerator: 'Space', registerAccelerator: false, click: () => send('play') },
        { type: 'separator' },
        { role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' },
        { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' },
      ],
    },
    { label: 'Help', submenu: [{ label: 'How it works && shortcuts', accelerator: 'F1', click: () => send('help') }] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.whenReady().then(async () => {
  if (managing) {
    // sprite-smear --register-context-menu / --unregister-context-menu: do it and exit, no window.
    let code = 0;
    try { await contextMenu.handleCli(process.argv); } catch (err) { console.error(err.message); code = 1; }
    app.exit(code);
    return;
  }
  if (!gotLock) return;
  protocol.handle('app', async request => {
    const url = new URL(request.url);
    const file = path.normalize(path.join(ROOT, decodeURIComponent(url.pathname)));
    if (!file.startsWith(ROOT)) return new Response('Forbidden', { status: 403 });
    try {
      const body = await fs.readFile(file);
      return new Response(body, { headers: { 'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' } });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
  buildMenu();
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

// Save one file, plus optional sidecar files next to it with the same name stem (e.g. sheet.png + sheet.json).
ipcMain.handle('save-file', async (_e, { title, defaultPath, filters, data, sidecars = [] }) => {
  const res = await dialog.showSaveDialog(win, { title, defaultPath, filters });
  if (res.canceled || !res.filePath) return null;
  await fs.writeFile(res.filePath, Buffer.from(data));
  const stem = res.filePath.replace(/\.[^./\\]+$/, '');
  for (const s of sidecars) await fs.writeFile(stem + s.ext, Buffer.from(s.data));
  return { path: res.filePath };
});

// Write several files into a folder the user picks.
ipcMain.handle('save-folder', async (_e, { title, files }) => {
  const res = await dialog.showOpenDialog(win, { title, properties: ['openDirectory', 'createDirectory'] });
  if (res.canceled || !res.filePaths[0]) return null;
  const dir = res.filePaths[0];
  for (const f of files) await fs.writeFile(path.join(dir, path.basename(f.name)), Buffer.from(f.data));
  return { dir, count: files.length };
});

ipcMain.handle('show-item', (_e, p) => { shell.showItemInFolder(p); });
