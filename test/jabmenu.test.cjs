// Tests for the JAB GameDev Tools menu protocol (electron/jabmenu.cjs) against an in-memory registry that
// behaves like HKCU\Software\Classes (case-insensitive names, recursive key deletion), plus the reg.exe
// adapter's output parser and .reg writer. Run: node test/jabmenu.test.cjs
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const jab = require('../electron/jabmenu.cjs');
const { parseQuery, buildRegFile, files: realFiles } = require('../electron/winreg.cjs');

// ---------------------------------------------------------------- fake registry
class FakeRegistry {
  constructor() { this.root = { name: 'Classes', values: new Map(), kids: new Map() }; this.notified = 0; }
  find(p, create) {
    let n = this.root;
    if (!p) return n;
    for (const part of p.split('\\')) {
      let c = n.kids.get(part.toLowerCase());
      if (!c) { if (!create) return null; c = { name: part, values: new Map(), kids: new Map() }; n.kids.set(part.toLowerCase(), c); }
      n = c;
    }
    return n;
  }
  async read(p) {
    const n = this.find(p, false);
    if (!n) return { exists: false, values: {}, subkeys: [] };
    return { exists: true, values: Object.fromEntries(n.values), subkeys: [...n.kids.values()].map(k => k.name) };
  }
  async apply(ops) {
    for (const o of ops) {
      if (o.op === 'deleteKey') {
        const parts = o.path.split('\\');
        const parent = this.find(parts.slice(0, -1).join('\\'), false);
        if (parent) parent.kids.delete(parts[parts.length - 1].toLowerCase());
      } else if (o.op === 'set') {
        this.find(o.path, true).values.set(o.name.toLowerCase(), { name: o.name, type: o.type, data: o.data });
      } else throw new Error('bad op ' + o.op);
    }
  }
  async notify() { this.notified++; }
  set(p, name, data, type = 'REG_SZ') { this.find(p, true).values.set(name.toLowerCase(), { name, type, data }); }
  get(p, name) { const n = this.find(p, false); const v = n && n.values.get(name.toLowerCase()); return v ? v.data : undefined; }
  has(p) { return !!this.find(p, false); }
  // Keys the protocol is told to leave alone: a non-extension target's own key (e.g. "*", "Directory")
  // stays even when we emptied it, because Windows owns it. Everything else must be gone.
  meaningful() {
    const allowed = new Set(['*', 'directory', 'directory\\background', 'systemfileassociations'].map(k => `${k}|<empty>`));
    return this.snapshot().filter(l => !allowed.has(l));
  }
  snapshot() {
    const out = [];
    const walk = (n, p) => {
      for (const v of n.values.values()) out.push(`${p.toLowerCase()}|${v.name.toLowerCase()}=${v.type}:${v.data}`);
      if (!n.values.size && !n.kids.size && p) out.push(`${p.toLowerCase()}|<empty>`);
      for (const k of n.kids.values()) walk(k, p ? `${p}\\${k.name}` : k.name);
    };
    walk(this.root, '');
    return out.sort();
  }
}

// ---------------------------------------------------------------- fixtures
const ICON = fs.readFileSync(path.join(__dirname, '..', 'electron', 'jab.ico'));
let tmpRoot;
function freshEnv() {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'jabmenu-'));
  return { reg: new FakeRegistry(), fsx: realFiles, iconFile: path.join(tmpRoot, 'JAB GameDev Tools', 'jab.ico') };
}
function makeTools(iconFile) {
  return {
    SpriteSmear: {
      id: 'SpriteSmear', name: 'Sprite Smear', iconRef: 'C:\\Apps\\Sprite Smear.exe,0',
      targets: ['.png', '.gif', '.jpg', '.jpeg', '.webp', '.bmp'],
      commands: [{ id: 'open', label: 'Open in Sprite Smear', command: '"C:\\Apps\\Sprite Smear.exe" "%1"' }],
      iconFile, iconBytes: ICON,
    },
    ChannelPacker: {
      id: 'ChannelPacker', name: 'Channel Packer', iconRef: 'C:\\Tools\\ChannelPacker.exe,0',
      targets: ['.png', '.tga', 'Directory'],
      commands: [
        { id: 'open', label: 'Open in Channel Packer', command: '"C:\\Tools\\ChannelPacker.exe" "%1"' },
        { id: 'red', label: 'Load into Red', command: '"C:\\Tools\\ChannelPacker.exe" --red "%1"', separatorBefore: true },
        { id: 'green', label: 'Load into Green', command: '"C:\\Tools\\ChannelPacker.exe" --green "%1"' },
      ],
      iconFile, iconBytes: ICON,
    },
    QuickThing: {
      id: 'QuickThing', name: 'Quick Thing', iconRef: 'C:\\Tools\\quick.exe,0',
      targets: ['*', 'Directory\\Background'],
      commands: [{ id: 'go', label: 'Quick Thing', command: '"C:\\Tools\\quick.exe" "%1"' }],
      iconFile, iconBytes: ICON,
    },
  };
}
const PK = t => jab.parentKey(t);
const MENU = s => `JAB.GameDevTools\\Menus\\${s}`;

// Every installed tool is reachable from each of its targets; nothing is left for tools that aren't.
function checkInvariants(env, tools, installed) {
  const { reg } = env;
  const bySlug = new Map();
  for (const t of Object.values(tools)) for (const target of t.targets) {
    const slug = jab.slugOf(target);
    if (!bySlug.has(slug)) bySlug.set(slug, { target, tools: [] });
    if (installed.includes(t.id)) bySlug.get(slug).tools.push(t.id);
  }
  for (const [slug, { target, tools: ids }] of bySlug) {
    if (ids.length) {
      assert.equal(reg.get(PK(target), 'ExtendedSubCommandsKey'), MENU(slug), `parent for ${target}`);
      assert.equal(reg.get(PK(target), 'MUIVerb'), 'JAB GameDev Tools');
      assert.equal(reg.get(MENU(slug), 'Target'), target);
      const listed = (reg.find(MENU(slug) + '\\shell', false)?.kids || new Map());
      assert.deepEqual([...listed.values()].map(k => k.name).sort(), [...ids].sort(), `tools listed for ${slug}`);
    } else {
      assert.ok(!reg.has(PK(target)), `no parent left for ${target}`);
      assert.ok(!reg.has(MENU(slug)), `no menu left for ${slug}`);
    }
  }
  for (const t of Object.values(tools)) {
    const multi = t.commands.length > 1;
    assert.equal(reg.has(`JAB.GameDevTools\\Tools\\${t.id}`), installed.includes(t.id) && multi, `Tools\\${t.id}`);
  }
  if (installed.length) {
    assert.equal(reg.get('JAB.GameDevTools', 'Protocol'), 1);
    assert.ok(fs.existsSync(env.iconFile), 'icon present');
  } else {
    assert.deepEqual(env.reg.meaningful(), [], 'registry fully cleaned');
    assert.ok(!fs.existsSync(env.iconFile), 'icon removed');
    assert.ok(!fs.existsSync(path.dirname(env.iconFile)), 'icon folder removed');
  }
}

function permutations(a) {
  if (a.length <= 1) return [a];
  return a.flatMap((x, i) => permutations([...a.slice(0, i), ...a.slice(i + 1)]).map(p => [x, ...p]));
}

// ---------------------------------------------------------------- tests
const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test('slugs', () => {
  assert.equal(jab.slugOf('.png'), 'png');
  assert.equal(jab.slugOf('.tar.gz'), 'tar_gz');
  assert.equal(jab.slugOf('Directory\\Background'), 'Directory_Background');
  assert.equal(jab.slugOf('*'), 'AllFiles');
  assert.equal(jab.parentKey('.png'), 'SystemFileAssociations\\.png\\shell\\JAB.GameDevTools');
  assert.equal(jab.parentKey('Directory'), 'Directory\\shell\\JAB.GameDevTools');
});

test('one-command tool: exact layout', async () => {
  const env = freshEnv(); const tools = makeTools(env.iconFile);
  await jab.register(env.reg, env.fsx, tools.SpriteSmear);
  const r = env.reg;
  assert.equal(r.get(PK('.png'), 'MUIVerb'), 'JAB GameDev Tools');
  assert.equal(r.get(PK('.png'), 'Icon'), env.iconFile);
  assert.equal(r.get(PK('.png'), 'ExtendedSubCommandsKey'), 'JAB.GameDevTools\\Menus\\png');
  assert.equal(r.get(MENU('jpeg'), 'Target'), '.jpeg');
  const entry = MENU('png') + '\\shell\\SpriteSmear';
  assert.equal(r.get(entry, 'MUIVerb'), 'Open in Sprite Smear');
  assert.equal(r.get(entry, 'Icon'), 'C:\\Apps\\Sprite Smear.exe,0');
  assert.equal(r.get(entry + '\\command', ''), '"C:\\Apps\\Sprite Smear.exe" "%1"');
  assert.equal(r.get(entry, 'ExtendedSubCommandsKey'), undefined);
  assert.ok(!r.has('JAB.GameDevTools\\Tools\\SpriteSmear'), 'one-command tool has no Tools key');
  assert.equal(r.get('JAB.GameDevTools', 'Protocol'), 1);
  assert.equal(r.get('JAB.GameDevTools', 'IconFile'), env.iconFile);
  assert.ok(fs.readFileSync(env.iconFile).equals(ICON));
  assert.ok(r.notified >= 1, 'SHChangeNotify called');
  assert.ok(await jab.isRegistered(r, tools.SpriteSmear));
});

test('multi-command tool: submenu + numbered commands + separator', async () => {
  const env = freshEnv(); const tools = makeTools(env.iconFile);
  await jab.register(env.reg, env.fsx, tools.ChannelPacker);
  const r = env.reg;
  const entry = MENU('png') + '\\shell\\ChannelPacker';
  assert.equal(r.get(entry, 'MUIVerb'), 'Channel Packer');
  assert.equal(r.get(entry, 'ExtendedSubCommandsKey'), 'JAB.GameDevTools\\Tools\\ChannelPacker');
  assert.equal(r.get('JAB.GameDevTools\\Tools\\ChannelPacker\\shell\\01_open', 'MUIVerb'), 'Open in Channel Packer');
  assert.equal(r.get('JAB.GameDevTools\\Tools\\ChannelPacker\\shell\\02_red', 'CommandFlags'), 0x20);
  assert.equal(r.get('JAB.GameDevTools\\Tools\\ChannelPacker\\shell\\03_green\\command', ''), '"C:\\Tools\\ChannelPacker.exe" --green "%1"');
  assert.equal(r.get(PK('Directory'), 'ExtendedSubCommandsKey'), MENU('Directory'));
});

test('register is idempotent', async () => {
  const env = freshEnv(); const tools = makeTools(env.iconFile);
  await jab.register(env.reg, env.fsx, tools.SpriteSmear);
  await jab.register(env.reg, env.fsx, tools.ChannelPacker);
  const once = env.reg.snapshot();
  await jab.register(env.reg, env.fsx, tools.SpriteSmear);
  await jab.register(env.reg, env.fsx, tools.ChannelPacker);
  await jab.register(env.reg, env.fsx, tools.SpriteSmear);
  assert.deepEqual(env.reg.snapshot(), once);
});

test('every install order × every uninstall order (3 tools, 36 runs)', async () => {
  const ids = ['SpriteSmear', 'ChannelPacker', 'QuickThing'];
  for (const inOrder of permutations(ids)) for (const outOrder of permutations(ids)) {
    const env = freshEnv(); const tools = makeTools(env.iconFile);
    const installed = [];
    for (const id of inOrder) { await jab.register(env.reg, env.fsx, tools[id]); installed.push(id); checkInvariants(env, tools, installed); }
    for (const id of outOrder) {
      await jab.unregister(env.reg, env.fsx, id, env.iconFile);
      installed.splice(installed.indexOf(id), 1);
      checkInvariants(env, tools, installed);
    }
  }
});

test('interleaved install/uninstall, re-install', async () => {
  const env = freshEnv(); const tools = makeTools(env.iconFile);
  const installed = new Set();
  const steps = [['+', 'ChannelPacker'], ['+', 'SpriteSmear'], ['-', 'ChannelPacker'], ['+', 'QuickThing'], ['+', 'ChannelPacker'],
    ['-', 'SpriteSmear'], ['+', 'SpriteSmear'], ['-', 'QuickThing'], ['-', 'SpriteSmear'], ['-', 'SpriteSmear'], ['-', 'ChannelPacker']];
  for (const [op, id] of steps) {
    if (op === '+') { await jab.register(env.reg, env.fsx, tools[id]); installed.add(id); }
    else { await jab.unregister(env.reg, env.fsx, id, env.iconFile); installed.delete(id); }
    checkInvariants(env, tools, [...installed]);
  }
});

test('other programs\' entries next to ours are never touched', async () => {
  const env = freshEnv(); const tools = makeTools(env.iconFile);
  env.reg.set('SystemFileAssociations\\.png\\shell\\EditWithFoo\\command', '', '"foo.exe" "%1"');
  env.reg.set('SystemFileAssociations\\.gif', 'PerceivedType', 'image');
  env.reg.set('Directory\\shell', '', 'none');
  await jab.register(env.reg, env.fsx, tools.SpriteSmear);
  await jab.register(env.reg, env.fsx, tools.ChannelPacker);
  await jab.unregister(env.reg, env.fsx, 'SpriteSmear', env.iconFile);
  await jab.unregister(env.reg, env.fsx, 'ChannelPacker', env.iconFile);
  assert.deepEqual(env.reg.snapshot(), [
    'directory\\shell|=REG_SZ:none',
    'systemfileassociations\\.gif|perceivedtype=REG_SZ:image',
    'systemfileassociations\\.png\\shell\\editwithfoo\\command|=REG_SZ:"foo.exe" "%1"',
  ]);
});

test('damaged parent is rebuilt; a parent pointing elsewhere is not deleted on uninstall', async () => {
  const env = freshEnv(); const tools = makeTools(env.iconFile);
  env.reg.set(PK('.png'), 'ExtendedSubCommandsKey', 'Something\\Else');
  env.reg.set(PK('.png') + '\\stale', 'x', 'y');
  env.reg.set(PK('.gif'), 'ExtendedSubCommandsKey', MENU('gif')); // MUIVerb missing → damaged
  await jab.register(env.reg, env.fsx, tools.SpriteSmear);
  assert.equal(env.reg.get(PK('.png'), 'ExtendedSubCommandsKey'), MENU('png'));
  assert.ok(!env.reg.has(PK('.png') + '\\stale'), 'damaged key recreated from scratch');
  assert.equal(env.reg.get(PK('.gif'), 'MUIVerb'), 'JAB GameDev Tools');
  // someone repoints the .bmp parent; our uninstall must leave it alone
  env.reg.set(PK('.bmp'), 'ExtendedSubCommandsKey', 'Other\\Menu');
  await jab.unregister(env.reg, env.fsx, 'SpriteSmear', env.iconFile);
  assert.equal(env.reg.get(PK('.bmp'), 'ExtendedSubCommandsKey'), 'Other\\Menu');
  assert.ok(!env.reg.has(PK('.png')));
});

test('joining keeps the existing parent, case-insensitively, and repairs only a missing icon', async () => {
  const env = freshEnv(); const tools = makeTools(env.iconFile);
  const other = path.join(tmpRoot, 'other.ico');
  fs.writeFileSync(other, ICON);
  env.reg.set('SystemFileAssociations\\.PNG\\Shell\\jab.gamedevtools', 'MUIVerb', 'JAB GameDev Tools');
  env.reg.set('SystemFileAssociations\\.PNG\\Shell\\jab.gamedevtools', 'ExtendedSubCommandsKey', 'jab.gamedevtools\\menus\\PNG');
  env.reg.set('SystemFileAssociations\\.PNG\\Shell\\jab.gamedevtools', 'Icon', other);
  env.reg.set(PK('.gif'), 'MUIVerb', 'JAB GameDev Tools');
  env.reg.set(PK('.gif'), 'ExtendedSubCommandsKey', MENU('gif'));
  env.reg.set(PK('.gif'), 'Icon', path.join(tmpRoot, 'deleted.ico'));
  await jab.register(env.reg, env.fsx, tools.SpriteSmear);
  assert.equal(env.reg.get(PK('.png'), 'Icon'), other, 'existing icon kept');
  assert.equal(env.reg.get(PK('.gif'), 'Icon'), env.iconFile, 'dead icon path repaired');
});

test('shared icon: written if missing or invalid, a valid existing one wins, repaired after deletion', async () => {
  const env = freshEnv(); const tools = makeTools(env.iconFile);
  fs.mkdirSync(path.dirname(env.iconFile), { recursive: true });
  // a valid but different .ico (another tool's copy) must be kept
  const tiny = Buffer.alloc(6 + 16 + 4); tiny.writeUInt16LE(1, 2); tiny.writeUInt16LE(1, 4);
  tiny.writeUInt8(1, 6); tiny.writeUInt8(1, 7); tiny.writeUInt32LE(4, 6 + 8); tiny.writeUInt32LE(22, 6 + 12);
  fs.writeFileSync(env.iconFile, tiny);
  await jab.register(env.reg, env.fsx, tools.SpriteSmear);
  assert.ok(fs.readFileSync(env.iconFile).equals(tiny), 'first tool\'s icon wins');
  fs.writeFileSync(env.iconFile, 'not an icon');
  await jab.register(env.reg, env.fsx, tools.SpriteSmear);
  assert.ok(fs.readFileSync(env.iconFile).equals(ICON), 'invalid icon replaced');
  fs.unlinkSync(env.iconFile);
  await jab.register(env.reg, env.fsx, tools.SpriteSmear);
  assert.ok(fs.existsSync(env.iconFile), 'deleted icon repaired');
  assert.ok(jab.isValidIco(ICON) && !jab.isValidIco(Buffer.from('nope')));
});

test('an update that drops file types leaves those menus', async () => {
  const env = freshEnv(); const tools = makeTools(env.iconFile);
  await jab.register(env.reg, env.fsx, tools.ChannelPacker);
  await jab.register(env.reg, env.fsx, tools.SpriteSmear);
  await jab.register(env.reg, env.fsx, { ...tools.SpriteSmear, targets: ['.png', '.gif'] });
  assert.ok(!env.reg.has(MENU('bmp')) && !env.reg.has(PK('.bmp')), '.bmp dropped and cleaned');
  assert.ok(!env.reg.has('SystemFileAssociations\\.bmp'), 'empty SystemFileAssociations\\.bmp removed');
  assert.ok(env.reg.has(MENU('png') + '\\shell\\SpriteSmear') && env.reg.has(MENU('png') + '\\shell\\ChannelPacker'));
  await jab.register(env.reg, env.fsx, { ...tools.ChannelPacker, targets: ['.tga'] });
  assert.ok(env.reg.has(PK('.png')), '.png parent stays while Sprite Smear uses it');
  assert.deepEqual([...env.reg.find(MENU('png') + '\\shell').kids.values()].map(k => k.name), ['SpriteSmear']);
});

test('changed command line (moved .exe) is rewritten on re-register', async () => {
  const env = freshEnv(); const tools = makeTools(env.iconFile);
  await jab.register(env.reg, env.fsx, tools.SpriteSmear);
  const moved = { ...tools.SpriteSmear, iconRef: 'D:\\New\\Sprite Smear.exe,0', commands: [{ id: 'open', label: 'Open in Sprite Smear', command: '"D:\\New\\Sprite Smear.exe" "%1"' }] };
  assert.equal(await jab.isRegistered(env.reg, moved), false);
  assert.equal(await jab.isRegistered(env.reg, moved, { checkCommand: false }), true);
  await jab.register(env.reg, env.fsx, moved);
  assert.equal(env.reg.get(MENU('webp') + '\\shell\\SpriteSmear\\command', ''), '"D:\\New\\Sprite Smear.exe" "%1"');
});

test('stale entries (tool deleted without uninstall) are cleaned by reinstall + uninstall', async () => {
  const env = freshEnv(); const tools = makeTools(env.iconFile);
  await jab.register(env.reg, env.fsx, { ...tools.SpriteSmear, targets: ['.png', '.gif', '.tif'] });
  await jab.register(env.reg, env.fsx, tools.SpriteSmear);   // newer version, files of the old one gone
  await jab.unregister(env.reg, env.fsx, 'SpriteSmear', env.iconFile);
  assert.deepEqual(env.reg.meaningful(), []);
});

test('invalid ids are rejected', async () => {
  const env = freshEnv(); const tools = makeTools(env.iconFile);
  await assert.rejects(jab.register(env.reg, env.fsx, { ...tools.SpriteSmear, id: 'Sprite Smear' }));
  await assert.rejects(jab.register(env.reg, env.fsx, { ...tools.SpriteSmear, commands: [{ id: 'a b', label: 'x', command: 'y' }] }));
});

// ---------------------------------------------------------------- reg.exe adapter pieces
test('parse reg query output (localized default, DWORD, subkeys, spaces in data)', () => {
  const key = 'HKEY_CURRENT_USER\\Software\\Classes\\SystemFileAssociations\\.png\\shell\\JAB.GameDevTools';
  const out = `\r\n${key}\r\n    MUIVerb    REG_SZ    JAB GameDev Tools\r\n    Icon    REG_SZ    C:\\Users\\Ana Lee\\AppData\\Local\\JAB GameDev Tools\\jab.ico\r\n`
    + `    (Standard)    REG_SZ    "C:\\A B\\x.exe" "%1"\r\n    CommandFlags    REG_DWORD    0x20\r\n    Empty    REG_SZ\r\n\r\n${key}\\command\r\n${key}\\Other\r\n`;
  const r = parseQuery(out, key);
  assert.equal(r.values.muiverb.data, 'JAB GameDev Tools');
  assert.equal(r.values.icon.data, 'C:\\Users\\Ana Lee\\AppData\\Local\\JAB GameDev Tools\\jab.ico');
  assert.equal(r.values[''].data, '"C:\\A B\\x.exe" "%1"');
  assert.equal(r.values.commandflags.data, 0x20);
  assert.equal(r.values.empty.data, '');
  assert.deepEqual(r.subkeys, ['command', 'Other']);
});

// Minimal .reg importer, to check that buildRegFile's output means exactly the ops it was given.
function importRegText(text, reg) {
  const BASE = 'HKEY_CURRENT_USER\\Software\\Classes';
  let current = null;
  for (const line of text.split('\r\n')) {
    if (!line || line.startsWith('Windows Registry Editor')) continue;
    let m;
    if ((m = /^\[-(.*)\]$/.exec(line))) { reg.apply([{ op: 'deleteKey', path: m[1].slice(BASE.length + 1) }]); current = null; continue; }
    if ((m = /^\[(.*)\]$/.exec(line))) { current = m[1] === BASE ? '' : m[1].slice(BASE.length + 1); reg.find(current, true); continue; }
    m = /^(@|"((?:[^"\\]|\\.)*)")=(?:"((?:[^"\\]|\\.)*)"|dword:([0-9a-f]{8}))$/.exec(line);
    assert.ok(m, 'bad .reg line: ' + line);
    const unesc = s => s.replace(/\\(.)/g, '$1');
    const name = m[1] === '@' ? '' : unesc(m[2]);
    if (m[4] !== undefined) reg.set(current, name, parseInt(m[4], 16), 'REG_DWORD');
    else reg.set(current, name, unesc(m[3]));
  }
}

test('.reg writer round-trips to the same registry state as the ops', async () => {
  const env = freshEnv(); const tools = makeTools(env.iconFile);
  // record the ops a real install would send, then compare direct application vs .reg text
  const recorded = [];
  const spy = Object.create(env.reg);
  spy.apply = async ops => { recorded.push(...ops); return env.reg.apply(ops); };
  spy.read = p => env.reg.read(p); spy.notify = async () => {};
  const weird = { ...tools.SpriteSmear, commands: [{ id: 'open', label: 'Open "quoted" \\ thing', command: '"C:\\Program Files\\Ünïcødé Tools\\Sprite Smear.exe" "%1"' }] };
  await jab.register(spy, env.fsx, tools.ChannelPacker);
  await jab.register(spy, env.fsx, weird);
  await jab.unregister(spy, env.fsx, 'ChannelPacker', env.iconFile);
  const direct = env.reg.snapshot();
  const viaFile = new FakeRegistry();
  importRegText(buildRegFile(recorded), viaFile);
  assert.deepEqual(viaFile.snapshot(), direct);
  assert.ok(buildRegFile([{ op: 'set', path: 'X', name: '', type: 'REG_SZ', data: '"a\\b"' }]).includes('@="\\"a\\\\b\\""'));
});

(async () => {
  let passed = 0, failed = 0;
  console.log('JAB context menu protocol');
  for (const t of tests) {
    try { await t.fn(); passed++; console.log('  ✓ ' + t.name); }
    catch (e) { failed++; console.log('  ✗ ' + t.name + '\n      ' + String(e.stack || e).split('\n').slice(0, process.env.FULL ? 40 : 4).join('\n      ')); }
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
