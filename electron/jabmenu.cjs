// JAB GameDev Tools shared context menu convention, protocol 1 (see CONVENTION.md).
// A JavaScript port of what jabmenu.c does. Registry access goes through an adapter so the
// same logic runs against the real Windows registry (winreg.cjs) or an in-memory fake (tests).
//
// Adapter interface (all paths are relative to HKCU\Software\Classes, case-insensitive):
//   read(path)  → { exists, values: { [lowercase name]: { name, type, data } }, subkeys: [names] }
//               (the unnamed default value has name '')
//   apply(ops)  → performs, in order: { op: 'deleteKey', path } (recursive, missing is fine)
//                                      { op: 'set', path, name, type: 'REG_SZ'|'REG_DWORD', data }
//   notify()    → SHChangeNotify(SHCNE_ASSOCCHANGED)
//
// The fs adapter: { exists(path), readFile(path) → Buffer|null, writeFile(path, buf), unlink(path), rmdirIfEmpty(path) }

'use strict';

const PROTOCOL = 1;
const ROOT = 'JAB.GameDevTools';
const PARENT_VERB = 'JAB.GameDevTools';
const PARENT_LABEL = 'JAB GameDev Tools';
const SEPARATOR_BEFORE = 0x20;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

const eqi = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();
const join = (...parts) => parts.filter(Boolean).join('\\');

/** Slug of a target: drop a leading ".", replace \ / . * with _, "*" → AllFiles. */
function slugOf(target) {
  if (target === '*') return 'AllFiles';
  return target.replace(/^\./, '').replace(/[\\/.*]/g, '_');
}

/** Parent key for a target: SystemFileAssociations\.ext\shell\… for extensions, <target>\shell\… otherwise. */
function parentKey(target) {
  return target.startsWith('.')
    ? join('SystemFileAssociations', target, 'shell', PARENT_VERB)
    : join(target, 'shell', PARENT_VERB);
}

const menusKey = slug => join(ROOT, 'Menus', slug);
const menuRef = slug => join(ROOT, 'Menus', slug);           // value of ExtendedSubCommandsKey
const toolsKey = toolId => join(ROOT, 'Tools', toolId);

function val(key, name) {
  const v = key && key.values ? key.values[String(name).toLowerCase()] : undefined;
  return v ? v.data : undefined;
}
const hasSub = (key, name) => !!key && key.exists && key.subkeys.some(k => eqi(k, name));

/** Is a .ico file valid enough to keep? (header, entry table and image data all inside the file) */
function isValidIco(buf) {
  if (!buf || buf.length < 6 + 16) return false;
  if (buf.readUInt16LE(0) !== 0 || buf.readUInt16LE(2) !== 1) return false;
  const n = buf.readUInt16LE(4);
  if (!n || buf.length < 6 + 16 * n) return false;
  for (let i = 0; i < n; i++) {
    const size = buf.readUInt32LE(6 + 16 * i + 8), off = buf.readUInt32LE(6 + 16 * i + 12);
    if (!size || off < 6 + 16 * n || off + size > buf.length) return false;
  }
  return true;
}

function validateTool(tool) {
  if (!ID_RE.test(tool.id || '')) throw new Error(`invalid ToolId "${tool.id}"`);
  if (!tool.targets || !tool.targets.length) throw new Error('tool has no targets');
  if (!tool.commands || !tool.commands.length) throw new Error('tool has no commands');
  for (const c of tool.commands) if (!ID_RE.test(c.id || '')) throw new Error(`invalid item id "${c.id}"`);
  if (!tool.iconFile) throw new Error('tool.iconFile (shared icon path) is required');
}

/** Ops that write the tool's entry inside Menus\<slug>\shell\<ToolId> (form depends on command count). */
function toolMenuOps(tool, slug) {
  const key = join(menusKey(slug), 'shell', tool.id);
  const ops = [{ op: 'deleteKey', path: key }];
  const icon = tool.iconRef;
  if (tool.commands.length === 1) {
    const c = tool.commands[0];
    ops.push({ op: 'set', path: key, name: 'MUIVerb', type: 'REG_SZ', data: c.label });
    if (icon) ops.push({ op: 'set', path: key, name: 'Icon', type: 'REG_SZ', data: icon });
    ops.push({ op: 'set', path: join(key, 'command'), name: '', type: 'REG_SZ', data: c.command });
  } else {
    ops.push({ op: 'set', path: key, name: 'MUIVerb', type: 'REG_SZ', data: tool.name });
    if (icon) ops.push({ op: 'set', path: key, name: 'Icon', type: 'REG_SZ', data: icon });
    ops.push({ op: 'set', path: key, name: 'ExtendedSubCommandsKey', type: 'REG_SZ', data: toolsKey(tool.id) });
  }
  return ops;
}

/** Ops for Tools\<ToolId>: always deleted; rewritten only for multi-command tools. */
function toolCommandOps(tool) {
  const ops = [{ op: 'deleteKey', path: toolsKey(tool.id) }];
  if (tool.commands.length > 1) {
    tool.commands.forEach((c, i) => {
      const key = join(toolsKey(tool.id), 'shell', `${String(i + 1).padStart(2, '0')}_${c.id}`);
      ops.push({ op: 'set', path: key, name: 'MUIVerb', type: 'REG_SZ', data: c.label });
      if (c.separatorBefore) ops.push({ op: 'set', path: key, name: 'CommandFlags', type: 'REG_DWORD', data: SEPARATOR_BEFORE });
      ops.push({ op: 'set', path: join(key, 'command'), name: '', type: 'REG_SZ', data: c.command });
    });
  }
  return ops;
}

function parentCreateOps(target, slug, iconFile) {
  const pk = parentKey(target);
  return [
    { op: 'set', path: pk, name: 'MUIVerb', type: 'REG_SZ', data: PARENT_LABEL },
    { op: 'set', path: pk, name: 'Icon', type: 'REG_SZ', data: iconFile },
    { op: 'set', path: pk, name: 'ExtendedSubCommandsKey', type: 'REG_SZ', data: menuRef(slug) },
  ];
}

/**
 * Take `toolId` out of Menus\<slug>; if no tool is left there, remove the menu and (if it still points at
 * this menu) the parent entry, then the parent's now-empty shell / SystemFileAssociations\.ext keys.
 * Returns { ops, menuRemoved }.
 */
async function removeFromMenu(reg, slug, toolId) {
  const ops = [];
  const shellKey = join(menusKey(slug), 'shell');
  const shell = await reg.read(shellKey);
  if (hasSub(shell, toolId)) ops.push({ op: 'deleteKey', path: join(shellKey, toolId) });
  const remaining = shell.exists ? shell.subkeys.filter(k => !eqi(k, toolId)) : [];
  if (remaining.length) return { ops, menuRemoved: false };

  const menu = await reg.read(menusKey(slug));
  const target = val(menu, 'Target');
  ops.push({ op: 'deleteKey', path: menusKey(slug) });
  if (target) {
    const pk = parentKey(target);
    const parent = await reg.read(pk);
    if (parent.exists && eqi(val(parent, 'ExtendedSubCommandsKey'), menuRef(slug))) {
      ops.push({ op: 'deleteKey', path: pk });
      // …\shell, then (for extensions) SystemFileAssociations\.ext, only if now completely empty.
      const pShellPath = pk.slice(0, pk.lastIndexOf('\\'));
      const pShell = await reg.read(pShellPath);
      const shellEmpty = pShell.exists && Object.keys(pShell.values).length === 0
        && pShell.subkeys.every(k => eqi(k, PARENT_VERB));
      if (shellEmpty) {
        ops.push({ op: 'deleteKey', path: pShellPath });
        if (target.startsWith('.')) {
          const sfaPath = join('SystemFileAssociations', target);
          const sfa = await reg.read(sfaPath);
          if (sfa.exists && Object.keys(sfa.values).length === 0 && sfa.subkeys.every(k => eqi(k, 'shell'))) {
            ops.push({ op: 'deleteKey', path: sfaPath });
          }
        }
      }
    }
  }
  return { ops, menuRemoved: true };
}

async function ensureIcon(fsx, tool) {
  if (!tool.iconBytes) return;
  const existing = await fsx.readFile(tool.iconFile);
  if (!isValidIco(existing)) await fsx.writeFile(tool.iconFile, tool.iconBytes);
}

/**
 * Register (install or update) a tool. Safe to run any number of times.
 * tool: { id, name, iconRef: 'C:\\path\\tool.exe,0', targets: ['.png', …],
 *         commands: [{ id, label, command, separatorBefore? }], iconFile, iconBytes }
 */
async function register(reg, fsx, tool) {
  validateTool(tool);
  const ops = [];
  const slugs = new Set();
  for (const target of tool.targets) {
    const slug = slugOf(target);
    slugs.add(slug.toLowerCase());
    // 1. parent: join / create / repair
    const pk = parentKey(target);
    const parent = await reg.read(pk);
    const intact = parent.exists && eqi(val(parent, 'ExtendedSubCommandsKey'), menuRef(slug)) && !!val(parent, 'MUIVerb');
    if (intact) {
      const icon = val(parent, 'Icon');
      if (!icon || !(await fsx.exists(icon))) ops.push({ op: 'set', path: pk, name: 'Icon', type: 'REG_SZ', data: tool.iconFile });
    } else {
      if (parent.exists) ops.push({ op: 'deleteKey', path: pk });
      ops.push(...parentCreateOps(target, slug, tool.iconFile));
    }
    // 2. this type's menu: Target + the tool's entry, written fresh
    ops.push({ op: 'set', path: menusKey(slug), name: 'Target', type: 'REG_SZ', data: target });
    ops.push(...toolMenuOps(tool, slug));
  }
  // 3. the tool's own commands
  ops.push(...toolCommandOps(tool));
  // 4. leave file types this version no longer supports
  const menus = await reg.read(join(ROOT, 'Menus'));
  if (menus.exists) {
    for (const slug of menus.subkeys) {
      if (slugs.has(slug.toLowerCase())) continue;
      const shell = await reg.read(join(menusKey(slug), 'shell'));
      if (!hasSub(shell, tool.id)) continue;
      ops.push(...(await removeFromMenu(reg, slug, tool.id)).ops);
    }
  }
  // 5. shared root + icon
  ops.push({ op: 'set', path: ROOT, name: 'Protocol', type: 'REG_DWORD', data: PROTOCOL });
  ops.push({ op: 'set', path: ROOT, name: 'IconFile', type: 'REG_SZ', data: tool.iconFile });
  await reg.apply(ops);
  await ensureIcon(fsx, tool);
  await reg.notify();
}

/** Unregister a tool. The last JAB tool out removes the shared root and icon. */
async function unregister(reg, fsx, toolId, iconFile) {
  if (!ID_RE.test(toolId || '')) throw new Error(`invalid ToolId "${toolId}"`);
  const ops = [{ op: 'deleteKey', path: toolsKey(toolId) }];
  const menus = await reg.read(join(ROOT, 'Menus'));
  let remainingMenus = menus.exists ? menus.subkeys.length : 0;
  if (menus.exists) {
    for (const slug of menus.subkeys) {
      const res = await removeFromMenu(reg, slug, toolId);
      ops.push(...res.ops);
      if (res.menuRemoved) remainingMenus--;
    }
  }
  const tools = await reg.read(join(ROOT, 'Tools'));
  const remainingTools = tools.exists ? tools.subkeys.filter(k => !eqi(k, toolId)).length : 0;
  let removeRoot = false, icon = iconFile;
  if (remainingMenus === 0 && remainingTools === 0) {
    const root = await reg.read(ROOT);
    removeRoot = root.exists;
    if (removeRoot) { icon = val(root, 'IconFile') || iconFile; ops.push({ op: 'deleteKey', path: ROOT }); }
  }
  await reg.apply(ops);
  if (removeRoot) {
    if (icon) {
      await fsx.unlink(icon);
      await fsx.rmdirIfEmpty(icon.slice(0, Math.max(icon.lastIndexOf('\\'), icon.lastIndexOf('/'))));
    }
  }
  await reg.notify();
}

/**
 * Is the tool registered for every one of these targets? With checkCommand, the command line must match too
 * (skip that when values may come back in a different code page, e.g. non-ASCII paths read through reg.exe).
 */
async function isRegistered(reg, tool, { checkCommand = true } = {}) {
  for (const target of tool.targets) {
    const slug = slugOf(target);
    const parent = await reg.read(parentKey(target));
    if (!parent.exists || !eqi(val(parent, 'ExtendedSubCommandsKey'), menuRef(slug))) return false;
    const entry = join(menusKey(slug), 'shell', tool.id);
    if (tool.commands.length === 1) {
      const cmd = await reg.read(join(entry, 'command'));
      if (!cmd.exists || (checkCommand && val(cmd, '') !== tool.commands[0].command)) return false;
    } else if (!(await reg.read(entry)).exists) return false;
  }
  return true;
}

module.exports = { register, unregister, isRegistered, slugOf, parentKey, isValidIco, PROTOCOL, ROOT, PARENT_LABEL };
