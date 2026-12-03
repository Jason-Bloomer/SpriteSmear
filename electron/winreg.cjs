// Windows registry adapter for jabmenu.cjs, using only built-in tools (no native modules):
//   reads   → reg.exe query
//   writes  → one generated .reg file per batch, applied with reg.exe import (no quoting pitfalls)
//   notify  → SHChangeNotify(SHCNE_ASSOCCHANGED) through PowerShell
// Everything is under HKEY_CURRENT_USER\Software\Classes, so no admin rights are needed.
'use strict';

const { execFile } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const BASE = 'HKEY_CURRENT_USER\\Software\\Classes';
const sys32 = () => path.join(process.env.SystemRoot || process.env.windir || 'C:\\Windows', 'System32');

function run(file, args, timeout = 20000) {
  return new Promise(resolve => {
    execFile(file, args, { windowsHide: true, timeout, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || ''), error: err });
    });
  });
}

/**
 * Parse `reg query <key>` output into { values, subkeys }.
 * The default value's name is localized ("(Default)", "(Standard)", …), so any name in parentheses counts as default.
 */
function parseQuery(stdout, fullKey) {
  const values = {}, subkeys = [];
  const self = fullKey.toLowerCase();
  let inKey = false;
  for (const raw of stdout.split(/\r?\n/)) {
    if (!raw.trim()) continue;
    if (/^HKEY_/i.test(raw)) {
      const k = raw.trim(), lk = k.toLowerCase();
      inKey = lk === self;
      if (!inKey && lk.startsWith(self + '\\')) {
        const rest = k.slice(fullKey.length + 1);
        if (!rest.includes('\\')) subkeys.push(rest);
      }
      continue;
    }
    if (!inKey) continue;
    const m = /^ {4}(.*?) {4}(REG_[A-Z_]+)(?: {4}(.*))?$/.exec(raw.replace(/\s+$/, ''));
    if (!m) continue;
    let name = m[1];
    if (/^\(.+\)$/.test(name)) name = '';
    let data = m[3] ?? '';
    if (m[2] === 'REG_DWORD' || m[2] === 'REG_QWORD') data = parseInt(data, 16);
    values[name.toLowerCase()] = { name, type: m[2], data };
  }
  return { values, subkeys };
}

const esc = s => String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"');

/** Build the text of a .reg file for a list of ops (see jabmenu.cjs). */
function buildRegFile(ops) {
  let out = 'Windows Registry Editor Version 5.00\r\n';
  let current = null;
  for (const op of ops) {
    const full = op.path ? `${BASE}\\${op.path}` : BASE;
    if (op.op === 'deleteKey') {
      out += `\r\n[-${full}]\r\n`;
      current = null;
    } else if (op.op === 'set') {
      if (/[\r\n]/.test(String(op.data))) throw new Error('registry values cannot contain line breaks');
      if (current !== full.toLowerCase()) { out += `\r\n[${full}]\r\n`; current = full.toLowerCase(); }
      const name = op.name ? `"${esc(op.name)}"` : '@';
      if (op.type === 'REG_DWORD') out += `${name}=dword:${(op.data >>> 0).toString(16).padStart(8, '0')}\r\n`;
      else out += `${name}="${esc(op.data)}"\r\n`;
    } else throw new Error(`unknown op ${op.op}`);
  }
  return out + '\r\n';
}

const SHCHANGE_PS = "Add-Type -Namespace JAB -Name Shell -MemberDefinition '[DllImport(\"shell32.dll\")] public static extern void SHChangeNotify(int e, uint f, System.IntPtr a, System.IntPtr b);'; [JAB.Shell]::SHChangeNotify(0x08000000, 0, [System.IntPtr]::Zero, [System.IntPtr]::Zero)";

const registry = {
  async read(rel) {
    const full = rel ? `${BASE}\\${rel}` : BASE;
    const res = await run(path.join(sys32(), 'reg.exe'), ['query', full]);
    if (res.code !== 0) return { exists: false, values: {}, subkeys: [] };
    return { exists: true, ...parseQuery(res.stdout, full) };
  },
  async apply(ops) {
    if (!ops.length) return;
    const file = path.join(os.tmpdir(), `jab-menu-${process.pid}-${Date.now()}.reg`);
    await fsp.writeFile(file, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(buildRegFile(ops), 'utf16le')]));
    try {
      const res = await run(path.join(sys32(), 'reg.exe'), ['import', file]);
      if (res.code !== 0) throw new Error(`reg import failed: ${(res.stderr || res.stdout).trim() || res.code}`);
    } finally {
      fsp.unlink(file).catch(() => {});
    }
  },
  async notify() {
    const ps = path.join(sys32(), 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const encoded = Buffer.from(SHCHANGE_PS, 'utf16le').toString('base64');
    await run(ps, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], 30000); // best effort
  },
};

const files = {
  async exists(p) { try { await fsp.access(p); return true; } catch { return false; } },
  async readFile(p) { try { return await fsp.readFile(p); } catch { return null; } },
  async writeFile(p, buf) { await fsp.mkdir(path.dirname(p), { recursive: true }); await fsp.writeFile(p, buf); },
  async unlink(p) { try { await fsp.unlink(p); } catch { /* already gone */ } },
  async rmdirIfEmpty(p) { try { if (fs.readdirSync(p).length === 0) await fsp.rmdir(p); } catch { /* not empty or gone */ } },
};

module.exports = { registry, files, parseQuery, buildRegFile, BASE };
