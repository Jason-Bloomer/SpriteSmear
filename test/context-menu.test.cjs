// First-run behaviour of electron/context-menu.cjs, with Electron's dialog and the Windows registry faked.
// Run: node test/context-menu.test.cjs
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxmenu-'));
process.env.LOCALAPPDATA = path.join(tmp, 'Local');
process.env.PORTABLE_EXECUTABLE_FILE = 'C:\\Users\\me\\Desktop\\SpriteSmear.exe';
Object.defineProperty(process, 'platform', { value: 'win32' });

// --- fakes
const dialogCalls = [];
let nextAnswer = 0;
const fakeElectron = {
  app: { isPackaged: true, getPath: () => path.join(tmp, 'userData'), getAppPath: () => tmp },
  dialog: { showMessageBox: async (_w, opts) => { dialogCalls.push(opts); return { response: opts.type === 'question' ? nextAnswer : 0 }; } },
};
const regLog = [];
const store = new Map(); // lowercase path → { values, kids:Set }
const fakeRegistry = {
  async read(p) {
    const k = store.get(p.toLowerCase());
    if (!k) return { exists: false, values: {}, subkeys: [] };
    return { exists: true, values: { ...k.values }, subkeys: [...k.kids] };
  },
  async apply(ops) {
    regLog.push(...ops);
    for (const o of ops) {
      if (o.op === 'deleteKey') {
        const lp = o.path.toLowerCase();
        for (const key of [...store.keys()]) if (key === lp || key.startsWith(lp + '\\')) store.delete(key);
        const parent = store.get(lp.slice(0, lp.lastIndexOf('\\')));
        if (parent) parent.kids.forEach(c => { if (c.toLowerCase() === o.path.split('\\').pop().toLowerCase()) parent.kids.delete(c); });
      } else {
        const parts = o.path.split('\\');
        for (let i = 1; i <= parts.length; i++) {
          const kp = parts.slice(0, i).join('\\').toLowerCase();
          if (!store.has(kp)) store.set(kp, { values: {}, kids: new Set() });
          if (i > 1) store.get(parts.slice(0, i - 1).join('\\').toLowerCase()).kids.add(parts[i - 1]);
        }
        store.get(o.path.toLowerCase()).values[o.name.toLowerCase()] = { name: o.name, type: o.type, data: o.data };
      }
    }
  },
  async notify() {},
};
const { files } = require('../electron/winreg.cjs');
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return fakeElectron;
  if (request.endsWith('winreg.cjs')) return { registry: fakeRegistry, files };
  return origLoad.apply(this, arguments);
};

const cm = require('../electron/context-menu.cjs');
const configFile = path.join(tmp, 'userData', 'config.json');
const config = () => JSON.parse(fs.readFileSync(configFile, 'utf8')).contextMenu;
const entry = 'JAB.GameDevTools\\Menus\\png\\shell\\SpriteSmear';
const cmdOf = () => fakeRegistry.read(entry + '\\command').then(r => r.values['']?.data);

const tests = [];
const test = (n, f) => tests.push([n, f]);

test('first run asks once; "Add to Menu" registers for image types only', async () => {
  nextAnswer = 0;
  await cm.onStartup({});
  assert.equal(dialogCalls.length, 1);
  assert.match(dialogCalls[0].message, /right-click menu/i);
  assert.deepEqual(dialogCalls[0].buttons, ['Add to Menu', 'No Thanks']);
  assert.deepEqual(config(), { asked: true, enabled: true, command: '"C:\\Users\\me\\Desktop\\SpriteSmear.exe" "%1"' });
  assert.equal(await cmdOf(), '"C:\\Users\\me\\Desktop\\SpriteSmear.exe" "%1"');
  for (const ext of ['png', 'gif', 'jpg', 'jpeg', 'webp', 'bmp']) assert.ok(store.has(`systemfileassociations\\.${ext}\\shell\\jab.gamedevtools`), ext);
  assert.ok(!store.has('systemfileassociations\\.txt\\shell\\jab.gamedevtools'));
  assert.ok(fs.existsSync(path.join(process.env.LOCALAPPDATA, 'JAB GameDev Tools', 'jab.ico')));
  assert.equal(cm.isEnabled(), true);
});

test('later runs never ask again and do nothing when nothing changed', async () => {
  const n = regLog.length;
  await cm.onStartup({}); await cm.onStartup({});
  assert.equal(dialogCalls.length, 1);
  assert.equal(regLog.length, n, 'no registry writes');
});

test('moved .exe → entries silently rewritten', async () => {
  process.env.PORTABLE_EXECUTABLE_FILE = 'D:\\Tools\\SpriteSmear.exe';
  await cm.onStartup({});
  assert.equal(dialogCalls.length, 1);
  assert.equal(await cmdOf(), '"D:\\Tools\\SpriteSmear.exe" "%1"');
  assert.equal(config().command, '"D:\\Tools\\SpriteSmear.exe" "%1"');
});

test('entries removed by something else → silently restored', async () => {
  await fakeRegistry.apply([{ op: 'deleteKey', path: 'JAB.GameDevTools' }, { op: 'deleteKey', path: 'SystemFileAssociations\\.png\\shell\\JAB.GameDevTools' }]);
  await cm.onStartup({});
  assert.ok(await cmdOf());
});

test('File-menu toggle removes and re-adds', async () => {
  assert.equal(await cm.toggle({}), false);
  assert.equal(cm.isEnabled(), false);
  assert.ok(![...store.keys()].some(k => k.includes('jab.gamedevtools')), 'all JAB keys gone (last tool out)');
  assert.ok(!fs.existsSync(path.join(process.env.LOCALAPPDATA, 'JAB GameDev Tools')), 'icon folder removed');
  await cm.onStartup({});
  assert.equal(dialogCalls.length, 1, 'turning it off does not bring the question back');
  assert.ok(!(await cmdOf()), 'and does not re-register');
  assert.equal(await cm.toggle({}), true);
  assert.ok(await cmdOf());
});

test('"No Thanks" on a fresh profile: nothing written, never asked again', async () => {
  fs.rmSync(path.join(tmp, 'userData'), { recursive: true, force: true });
  await cm.disable();
  fs.rmSync(path.join(tmp, 'userData'), { recursive: true, force: true });
  const n = regLog.length;
  nextAnswer = 1;
  await cm.onStartup({});
  assert.equal(dialogCalls.length, 2);
  assert.equal(regLog.length, n, 'no registry writes');
  assert.deepEqual(config(), { asked: true, enabled: false });
  await cm.onStartup({}); await cm.onStartup({});
  assert.equal(dialogCalls.length, 2, 'never asked again');
});

test('closing the dialog counts as an answer too', async () => {
  fs.rmSync(path.join(tmp, 'userData'), { recursive: true, force: true });
  fakeElectron.dialog.showMessageBox = async (_w, opts) => { dialogCalls.push(opts); return { response: opts.cancelId }; };
  await cm.onStartup({});
  await cm.onStartup({});
  assert.equal(dialogCalls.length, 3);
  assert.equal(config().enabled, false);
});

test('dev runs (not packaged) never ask', async () => {
  fs.rmSync(path.join(tmp, 'userData'), { recursive: true, force: true });
  fakeElectron.app.isPackaged = false;
  await cm.onStartup({});
  assert.equal(dialogCalls.length, 3);
  fakeElectron.app.isPackaged = true;
});

test('command-line flags', async () => {
  assert.equal(await cm.handleCli(['x', '--register-context-menu']), true);
  assert.ok(await cmdOf());
  assert.equal(await cm.handleCli(['x', '--unregister-context-menu']), true);
  assert.ok(!(await cmdOf()));
  assert.equal(await cm.handleCli(['x', 'file.png']), false);
});

(async () => {
  let passed = 0, failed = 0;
  console.log('Context menu first-run behaviour');
  for (const [name, fn] of tests) {
    try { await fn(); passed++; console.log('  ✓ ' + name); }
    catch (e) { failed++; console.log('  ✗ ' + name + '\n      ' + String(e.stack || e).split('\n').slice(0, 6).join('\n      ')); }
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
})();
