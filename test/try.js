// Usage: node test/try.js <sheet.png> <out.png> [key=value ...]
import { readFileSync, writeFileSync } from 'node:fs';
import { readPng, writePng } from '../cli/png.js';
import { detectGrid } from '../src/core/sheet.js';
import { normalizeSettings, setPath, FIELD_BY_KEY, coerce, PRESETS, applyPreset } from '../src/core/settings.js';
import { buildFrames } from '../src/core/project.js';
import { processAnimation } from '../src/core/pipeline.js';
import { montage } from './viz.js';
const [, , input, out, ...kv] = process.argv;
let s = normalizeSettings();
const img = readPng(readFileSync(input));
const g = detectGrid(img);
Object.assign(s.input, { frameW: g.frameW, frameH: g.frameH });
for (const p of kv) {
  const [k, v] = p.split('=');
  if (k === 'preset') { s = applyPreset(s, PRESETS.find(x => x.id === v)); continue; }
  setPath(s, k, coerce(FIELD_BY_KEY[k], v));
}
const built = buildFrames([{ name: 'x', kind: 'image', raster: img }], s);
const res = processAnimation(built.frames, built.durations, s);
writeFileSync(out, writePng(montage(built.frames, res, 4)));
console.log(res.detection.map((d, i) => `${i}:${d.flagged ? '*' : ''}${d.level.toFixed(2)}(${res.analyses[i].method[0]})`).join(' '));
