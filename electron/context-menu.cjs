// Sprite Smear's entry in the shared "JAB GameDev Tools" Explorer menu (Windows only).
// First run: ask once whether to add it. The answer is stored and the question is never shown again;
// File ▸ "Show in Explorer Right-Click Menu" turns it on/off later.
'use strict';

const { app, dialog } = require('electron');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const jab = require('./jabmenu.cjs');

const TOOL_ID = 'SpriteSmear';
const TOOL_NAME = 'Sprite Smear';
const TARGETS = ['.png', '.gif', '.jpg', '.jpeg', '.webp', '.bmp'];

const supported = () => process.platform === 'win32';

// The portable .exe unpacks itself to a temp folder on every launch; the menu must point at the .exe itself.
const exePath = () => process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;

function commandLine() {
  const exe = exePath();
  return app.isPackaged ? `"${exe}" "%1"` : `"${exe}" "${app.getAppPath()}" "%1"`;
}

function sharedIconFile() {
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(local, 'JAB GameDev Tools', 'jab.ico');
}

function tool() {
  return {
    id: TOOL_ID,
    name: TOOL_NAME,
    iconRef: `${exePath()},0`,
    targets: TARGETS,
    commands: [{ id: 'open', label: 'Open in Sprite Smear', command: commandLine() }],
    iconFile: sharedIconFile(),
    iconBytes: fs.readFileSync(path.join(__dirname, 'jab.ico')),
  };
}

// ---- remembered state: userData/config.json → { contextMenu: { asked, enabled, command } }
const configPath = () => path.join(app.getPath('userData'), 'config.json');
function loadConfig() {
  try { return JSON.parse(fs.readFileSync(configPath(), 'utf8')); } catch { return {}; }
}
function saveMenuState(patch) {
  const cfg = loadConfig();
  cfg.contextMenu = { ...(cfg.contextMenu || {}), ...patch };
  fs.mkdirSync(path.dirname(configPath()), { recursive: true });
  fs.writeFileSync(configPath(), JSON.stringify(cfg, null, 2));
}
const menuState = () => loadConfig().contextMenu || {};

function adapters() {
  const { registry, files } = require('./winreg.cjs');
  return { registry, files };
}

async function enable() {
  const { registry, files } = adapters();
  await jab.register(registry, files, tool());
  saveMenuState({ asked: true, enabled: true, command: commandLine() });
}

async function disable() {
  const { registry, files } = adapters();
  await jab.unregister(registry, files, TOOL_ID, sharedIconFile());
  saveMenuState({ asked: true, enabled: false, command: null });
}

const isEnabled = () => supported() && !!menuState().enabled;

function showError(win, action, err) {
  dialog.showMessageBox(win, {
    type: 'error', title: TOOL_NAME, message: `Could not ${action} the Explorer right-click menu.`,
    detail: String(err && err.message || err), noLink: true,
  });
}

/**
 * Call once the main window is visible. Asks the first-run question (packaged builds only), or silently
 * re-registers if the entry is on but the .exe has moved or the entries were removed.
 */
async function onStartup(win) {
  if (!supported()) return;
  const st = menuState();
  if (!st.asked) {
    if (!app.isPackaged && !process.env.SPRITE_SMEAR_ASK_MENU) return; // don't register electron.exe in dev runs
    // Record the question as asked first, so it is never shown twice even if something below fails.
    saveMenuState({ asked: true, enabled: false });
    const { response } = await dialog.showMessageBox(win, {
      type: 'question',
      title: TOOL_NAME,
      message: 'Add Sprite Smear to the right-click menu for images?',
      detail: 'Right-clicking a PNG, GIF, JPEG, WebP or BMP file in File Explorer will then show\n'
        + '"JAB GameDev Tools ▸ Open in Sprite Smear".\n\n'
        + 'On Windows 11 it is under "Show more options". No admin rights are needed, and you can '
        + 'change this at any time under File ▸ Show in Explorer Right-Click Menu.',
      buttons: ['Add to Menu', 'No Thanks'],
      defaultId: 0, cancelId: 1, noLink: true,
    });
    if (response === 0) {
      try { await enable(); } catch (err) { showError(win, 'add', err); }
    }
    return;
  }
  if (st.enabled) {
    try {
      const { registry } = adapters();
      const moved = st.command !== commandLine();
      if (moved || !(await jab.isRegistered(registry, tool(), { checkCommand: false }))) await enable();
    } catch (err) {
      console.error('context menu refresh failed:', err);
    }
  }
}

/** Toggle from the File menu. Returns the new state. */
async function toggle(win) {
  const on = isEnabled();
  try {
    if (on) await disable(); else await enable();
    return !on;
  } catch (err) {
    showError(win, on ? 'remove' : 'add', err);
    return on;
  }
}

/** Command-line management: --register-context-menu / --unregister-context-menu. Returns true if handled. */
async function handleCli(argv) {
  if (!supported()) return false;
  if (argv.includes('--register-context-menu')) { await enable(); return true; }
  if (argv.includes('--unregister-context-menu')) { await disable(); return true; }
  return false;
}

module.exports = { supported, isEnabled, onStartup, toggle, handleCli, enable, disable, tool, TOOL_ID, TARGETS };
