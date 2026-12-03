// Engine tests: node test/run.js
import { readFileSync, mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { readPng } from '../cli/png.js';
import { Raster, ALPHA_CUTOFF } from '../src/core/raster.js';
import { detectGrid, sliceSheet, packSheet } from '../src/core/sheet.js';
import { encodeGif, decodeGif } from '../src/core/gif.js';
import { parsePaletteText, extractPalette, Palette, ditherThreshold } from '../src/core/palette.js';
import { normalizeSettings, applyPreset, PRESETS, defaultSettings, ALL_FIELDS } from '../src/core/settings.js';
import { buildFrames } from '../src/core/project.js';
import { processAnimation } from '../src/core/pipeline.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const sample = n => readPng(readFileSync(join(root, 'examples/samples', `${n}-sheet.png`)));
let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { failed++; console.log('  ✗ ' + name + '\n      ' + (e.stack || e).toString().split('\n').slice(0, 3).join('\n      ')); }
}
function assert(c, msg) { if (!c) throw new Error(msg || 'assertion failed'); }
function eq(a, b, msg) { if (a !== b) throw new Error(`${msg || 'expected equal'}: ${a} !== ${b}`); }

function run(name, extra = {}, opts = {}) {
  const img = sample(name);
  const g = detectGrid(img);
  const s = normalizeSettings({ input: { frameW: g.frameW, frameH: g.frameH } }, extra);
  const built = buildFrames([{ name, kind: 'image', raster: img }], s);
  return { built, res: processAnimation(built.frames, built.durations, s, opts), s };
}

console.log('settings');
test('defaults cover every field', () => { const d = defaultSettings(); for (const f of ALL_FIELDS) assert(f.key.split('.').reduce((o, k) => o?.[k], d) !== undefined, f.key); });
test('normalize clamps and drops junk', () => {
  const s = normalizeSettings({ smear: { length: 99, color: 'nope' }, bogus: 1 });
  eq(s.smear.length, 2); eq(s.smear.color, 'source'); assert(!('bogus' in s));
});
test('every preset normalizes', () => { for (const p of PRESETS) applyPreset(defaultSettings(), p); });
test('preset keeps input settings', () => {
  const s = normalizeSettings({ input: { frameW: 17 } });
  eq(applyPreset(s, PRESETS.find(p => p.id === 'cartoon')).input.frameW, 17);
});

console.log('sheets');
test('grid detection on samples', () => {
  const b = detectGrid(sample('ball')); eq(b.frameW, 32); eq(b.frameH, 48); eq(b.cols, 11);
  const s = detectGrid(sample('swing')); eq(s.frameW, 48); eq(s.frameH, 48);
  const d = detectGrid(sample('dash')); eq(d.frameW, 72); eq(d.frameH, 32); eq(d.rows, 1);
});
test('slice by count and trailing-empty drop', () => {
  const img = sample('swing');
  const wide = new Raster(img.width + 96, img.height);
  for (let y = 0; y < img.height; y++) wide.data.set(img.data.subarray(y * img.width * 4, (y + 1) * img.width * 4), y * wide.width * 4);
  const { frames } = sliceSheet(wide, { sliceMode: 'count', cols: 8, rows: 1, skipEmpty: 'trailing' });
  eq(frames.length, 6);
});
test('pack sheet layout', () => {
  const f = [new Raster(4, 4), new Raster(4, 4), new Raster(4, 4)];
  const p = packSheet(f, { columns: 2, padding: 1 });
  eq(p.raster.width, 12); eq(p.raster.height, 12); eq(p.rects[2].y, 7);
});

console.log('gif');
test('encode → decode round trip keeps pixels and delays', () => {
  const { res } = run('swing');
  const frames = res.frames.map(f => f.raster);
  const gif = encodeGif(frames, { delays: res.frames.map(f => f.duration) });
  const back = decodeGif(gif);
  eq(back.frames.length, frames.length);
  for (let i = 0; i < frames.length; i++) {
    const a = frames[i].data, b = back.frames[i].raster.data;
    for (let j = 0; j < a.length; j += 4) {
      const oa = a[j + 3] >= ALPHA_CUTOFF, ob = b[j + 3] >= ALPHA_CUTOFF;
      if (oa !== ob || (oa && (a[j] !== b[j] || a[j + 1] !== b[j + 1] || a[j + 2] !== b[j + 2]))) throw new Error(`pixel mismatch frame ${i} at ${j / 4}`);
    }
    assert(Math.abs(back.frames[i].delay - Math.max(20, Math.round(res.frames[i].duration / 10) * 10)) <= 10, 'delay');
  }
});
test('decodes sample GIF', () => { const g = decodeGif(readFileSync(join(root, 'examples/samples/swing.gif'))); eq(g.frames.length, 6); eq(g.frames[0].delay, 300); });

console.log('palette');
test('parse GIMP / JASC / hex / paint.net', () => {
  eq(parsePaletteText('GIMP Palette\nName: x\n#\n 0 0 0 black\n255 255 255\twhite\n').length, 2);
  eq(parsePaletteText('JASC-PAL\n0100\n2\n10 20 30\n40 50 60\n')[1][2], 60);
  eq(parsePaletteText('ff0000\n00ff00\n').length, 2);
  eq(parsePaletteText('; paint.net\nFF0000FF\n')[0][2], 255);
});
test('shade ramp goes darker', () => {
  const p = new Palette([[20, 20, 30], [120, 40, 40], [200, 60, 60], [250, 150, 140]]);
  const red = p.nearest(200, 60, 60);
  const d = p.colors[p.shade(red, 1)];
  assert(d[0] < 200, 'darker red');
});
test('dither thresholds in (0,1)', () => { for (const pat of ['bayer2', 'bayer4', 'bayer8', 'checker', 'noise']) for (let i = 0; i < 64; i++) { const t = ditherThreshold(pat, i % 8, i >> 3, 3); assert(t > 0 && t < 1, pat); } });

console.log('pipeline');
test('fast moves detected on the ball drop and bounce only', () => {
  const { res } = run('ball');
  const flagged = res.detection.map((d, i) => (d.flagged ? i : -1)).filter(i => i >= 0);
  eq(JSON.stringify(flagged), JSON.stringify([4, 6]));
});
test('in-betweens inserted and total time preserved (split timing)', () => {
  const { res, built } = run('ball');
  eq(res.frames.filter(f => f.kind === 'inbetween').length, 2);
  const tIn = built.durations.reduce((a, b) => a + b, 0), tOut = res.frames.reduce((a, f) => a + f.duration, 0);
  assert(Math.abs(tIn - tOut) <= 2, `${tIn} vs ${tOut}`);
});
test('palette lock: every output pixel is a sprite color', () => {
  for (const preset of PRESETS) {
    for (const name of ['ball', 'swing', 'dash']) {
      const img = sample(name);
      const pal = new Set(extractPalette([img]).map(c => c.join()));
      const { res } = run(name, applyPreset(normalizeSettings({ output: { mode: 'both' } }), preset));
      for (const f of res.frames) {
        const d = f.raster.data;
        for (let j = 0; j < d.length; j += 4) {
          if (d[j + 3] === 0) continue;
          if (d[j + 3] !== 255) throw new Error(`${preset.id}/${name}: semi-transparent pixel`);
          if (!pal.has(`${d[j]},${d[j + 1]},${d[j + 2]}`)) throw new Error(`${preset.id}/${name}: off-palette color ${d[j]},${d[j + 1]},${d[j + 2]}`);
        }
      }
    }
  }
});
test('external palette is respected', () => {
  const palette = [[0, 0, 0], [255, 255, 255], [255, 0, 0]];
  const { res } = run('ball', { smear: { color: 'custom', customColor: '#00ff00' } }, { palette });
  const ib = res.frames.find(f => f.kind === 'inbetween');
  const d = ib.raster.data;
  for (let j = 0; j < d.length; j += 4) if (d[j + 3] && d[j + 1] === 255 && d[j] === 0) throw new Error('unsnapped green');
});
test('swing moves are fitted as arcs around the shoulder', () => {
  const { res } = run('swing');
  const strike = res.analyses[2];
  eq(strike.method, 'arc');
  assert(Math.abs(strike.rotation.cx - 23) <= 3 && Math.abs(strike.rotation.cy - 24) <= 3, 'pivot near shoulder');
  assert(Math.abs(strike.rotation.theta * 180 / Math.PI - 135) < 12, 'about 135°');
});
test('dash detected as whole-sprite move', () => { const { res } = run('dash'); eq(res.analyses[2].method, 'whole'); assert(res.detection[2].flagged); });
test('overrides: off removes, on adds, inbetweens count', () => {
  const base = run('ball').res.frames.length;
  eq(run('ball', {}, { overrides: { 4: { mode: 'off' } } }).res.frames.length, base - 1);
  eq(run('ball', {}, { overrides: { 3: { mode: 'on' } } }).res.frames.length, base + 1);
  eq(run('ball', {}, { overrides: { 4: { mode: 'auto', inbetweens: 3 } } }).res.frames.length, base + 2);
});
test('paint mode keeps frame count', () => { const { res, built } = run('swing', { output: { mode: 'paint' } }); eq(res.frames.length, built.frames.length); assert(res.frames.some(f => f.kind === 'painted')); });
test('margin expands frames', () => { const { res } = run('ball', { output: { margin: 8 } }); eq(res.frames[0].raster.width, 48); });
test('deterministic for a seed', () => {
  const a = run('swing').res.frames[1].raster.data, b = run('swing').res.frames[1].raster.data;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) throw new Error('differs');
});
test('every method runs', () => { for (const method of ['auto', 'parts', 'region', 'whole']) run('swing', { detect: { method } }); });

console.log('cli');
test('CLI writes sheet, json and gif', () => {
  const dir = mkdtempSync(join(tmpdir(), 'smear-'));
  const out = execFileSync('node', [join(root, 'cli/smear.js'), join(root, 'examples/samples/swing.gif'), '-o', join(dir, 'o.png'), '--gif', join(dir, 'o.gif'), '--preset', 'snappy', '--set', 'lines.count=4', '--override', '0:off'], { encoding: 'utf8' });
  assert(existsSync(join(dir, 'o.png')) && existsSync(join(dir, 'o.json')) && existsSync(join(dir, 'o.gif')), 'files');
  const json = JSON.parse(readFileSync(join(dir, 'o.json'), 'utf8'));
  assert(Object.keys(json.frames).length > 6, 'frames in json');
  assert(/fast moves/.test(out));
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
