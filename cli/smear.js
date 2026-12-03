#!/usr/bin/env node
// Command-line front end: same engine and settings as the app, for batch work and build scripts.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { basename, extname, join, dirname } from 'node:path';
import { readPng, writePng } from './png.js';
import { decodeGif, encodeGif } from '../src/core/gif.js';
import { detectGrid } from '../src/core/sheet.js';
import { parsePaletteText, paletteFromImage } from '../src/core/palette.js';
import { buildFrames, buildSheet, naturalSort } from '../src/core/project.js';
import { processAnimation } from '../src/core/pipeline.js';
import { normalizeSettings, applyPreset, PRESETS, ALL_FIELDS, FIELD_BY_KEY, setPath, coerce, hexToRgbSafe } from './settings-cli.js';

const HELP = `
Sprite Smear — generate smear frames for sprite animations

Usage:
  sprite-smear <input...> [options]

Inputs:
  One PNG                 a sprite sheet (grid auto-detected unless --frame / --grid)
  Several PNGs            one frame per file, in natural filename order
  A GIF                   every frame, with its own delay (use --fps / --ms to override)

Options:
  -o, --out <file.png>    output sprite sheet (default: <input>-smeared.png)
  --frame <W>x<H>         frame size, e.g. --frame 32x32
  --grid <C>x<R>          columns x rows instead of frame size
  --fps <n>               source frames per second
  --ms <n>                source milliseconds per frame
  --no-loop               don't treat the last→first frame jump as a move
  --preset <id>           start from a preset (see --list-presets)
  --settings <file.json>  settings exported from the app
  --set <key>=<value>     change any setting (repeatable), e.g. --set smear.length=1.4
  --palette <file>        .gpl / .pal / .hex / .txt / .png palette to lock to
  --override <spec>       per-move override, repeatable. <spec> = <index>:<on|off|auto>[,strength=1.5][,angle=90][,inbetweens=2]
  --json <hash|array|none>  data file format (default hash)
  --gif <file.gif>        also write an animated GIF preview
  --gif-scale <n>         GIF upscale factor (default 4)
  --frames <dir>          also write each output frame as a PNG
  --report                print the speed of every move and what was done
  --list-settings         list every setting key with its default and description
  --list-presets          list presets
  -h, --help              show this help
`;

function fail(msg) { console.error('Error: ' + msg); process.exit(1); }

function parseArgs(argv) {
  const a = { inputs: [], sets: [], overrides: [] };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    const next = () => { if (i + 1 >= argv.length) fail(`${t} needs a value`); return argv[++i]; };
    switch (t) {
      case '-h': case '--help': a.help = true; break;
      case '-o': case '--out': a.out = next(); break;
      case '--frame': a.frame = next(); break;
      case '--grid': a.grid = next(); break;
      case '--fps': a.fps = next(); break;
      case '--ms': a.ms = next(); break;
      case '--no-loop': a.noLoop = true; break;
      case '--preset': a.preset = next(); break;
      case '--settings': a.settings = next(); break;
      case '--set': a.sets.push(next()); break;
      case '--palette': a.palette = next(); break;
      case '--override': a.overrides.push(next()); break;
      case '--json': a.json = next(); break;
      case '--gif': a.gif = next(); break;
      case '--gif-scale': a.gifScale = next(); break;
      case '--frames': a.framesDir = next(); break;
      case '--report': a.report = true; break;
      case '--list-settings': a.listSettings = true; break;
      case '--list-presets': a.listPresets = true; break;
      default:
        if (t.startsWith('-')) fail(`unknown option ${t} (see --help)`);
        a.inputs.push(t);
    }
  }
  return a;
}

function parseOverride(spec) {
  const m = /^(\d+):(on|off|auto)(.*)$/i.exec(spec.trim());
  if (!m) fail(`bad --override "${spec}"`);
  const ov = { mode: m[2].toLowerCase() };
  for (const part of m[3].split(',').filter(Boolean)) {
    const [k, v] = part.split('=');
    if (!['strength', 'angle', 'inbetweens'].includes(k)) fail(`unknown override field "${k}"`);
    ov[k] = Number(v);
  }
  return [Number(m[1]), ov];
}

function main() {
  const a = parseArgs(process.argv.slice(2));
  if (a.help) { console.log(HELP); return; }
  if (a.listPresets) {
    for (const p of PRESETS) console.log(`${p.id.padEnd(14)} ${p.name} — ${p.description}`);
    return;
  }
  if (a.listSettings) {
    for (const f of ALL_FIELDS) {
      const opts = f.options ? ` [${f.options.map(o => o.value).join('|')}]` : f.min !== undefined ? ` [${f.min}..${f.max}]` : '';
      console.log(`${f.key.padEnd(24)} = ${String(f.default).padEnd(12)}${opts}\n    ${f.help}`);
    }
    return;
  }
  if (!a.inputs.length) { console.log(HELP); process.exit(1); }

  // ---- settings: defaults ← settings file ← preset ← flags ← --set
  let s = normalizeSettings();
  if (a.settings) {
    const raw = JSON.parse(readFileSync(a.settings, 'utf8'));
    s = normalizeSettings(raw.settings || raw);
  }
  if (a.preset) {
    const p = PRESETS.find(x => x.id === a.preset);
    if (!p) fail(`unknown preset "${a.preset}" (see --list-presets)`);
    s = applyPreset(s, p);
  }
  // ---- load inputs
  const files = a.inputs.some(f => /\.png$/i.test(f)) && a.inputs.length > 1 ? naturalSort(a.inputs) : a.inputs;
  const sources = files.map(file => {
    const buf = readFileSync(file);
    if (/\.gif$/i.test(file)) {
      const g = decodeGif(buf);
      return { name: basename(file), kind: 'gif', gifFrames: g.frames.map(f => ({ raster: f.raster, delay: f.delay })) };
    }
    return { name: basename(file), kind: 'image', raster: readPng(buf) };
  });
  const isGif = sources.length === 1 && sources[0].kind === 'gif';
  if (isGif) s.input.timing = 'source';

  if (sources.length === 1 && sources[0].kind === 'image') {
    if (a.frame) {
      const m = /^(\d+)x(\d+)$/i.exec(a.frame); if (!m) fail('--frame must look like 32x32');
      Object.assign(s.input, { sliceMode: 'size', frameW: +m[1], frameH: +m[2] });
    } else if (a.grid) {
      const m = /^(\d+)x(\d+)$/i.exec(a.grid); if (!m) fail('--grid must look like 8x2');
      Object.assign(s.input, { sliceMode: 'count', cols: +m[1], rows: +m[2] });
    } else {
      const g = detectGrid(sources[0].raster);
      Object.assign(s.input, { sliceMode: 'size', frameW: g.frameW, frameH: g.frameH });
      console.log(`Detected ${g.cols}x${g.rows} grid of ${g.frameW}x${g.frameH} frames${g.confident ? '' : ' (guess — use --frame to set it)'}`);
    }
  }
  if (a.fps) { s.input.timing = 'fps'; s.input.fps = Number(a.fps); }
  if (a.ms) { s.input.timing = 'ms'; s.input.frameMs = Number(a.ms); }
  if (a.noLoop) s.input.loop = false;
  if (a.json) s.export.json = a.json;
  if (a.gifScale) s.export.gifScale = Number(a.gifScale);
  for (const kv of a.sets) {
    const eq = kv.indexOf('=');
    if (eq < 0) fail(`--set needs key=value, got "${kv}"`);
    const key = kv.slice(0, eq), val = kv.slice(eq + 1);
    const f = FIELD_BY_KEY[key];
    if (!f) fail(`unknown setting "${key}" (see --list-settings)`);
    setPath(s, key, coerce(f, val));
  }
  s = normalizeSettings(s);

  let palette = null;
  if (a.palette) {
    const buf = readFileSync(a.palette);
    palette = /\.png$/i.test(a.palette) ? paletteFromImage(readPng(buf)) : parsePaletteText(buf.toString('utf8'));
    if (!palette.length) fail(`no colors found in ${a.palette}`);
  }
  const overrides = Object.fromEntries(a.overrides.map(parseOverride));

  const built = buildFrames(sources, s);
  if (built.frames.length < 2) fail('need at least 2 frames — check --frame / --grid');
  const t0 = Date.now();
  const result = processAnimation(built.frames, built.durations, s, { overrides, palette });
  const ms = Date.now() - t0;

  const out = a.out || join(dirname(files[0]), basename(files[0], extname(files[0])) + '-smeared.png');
  const sheet = buildSheet(result, s, built, basename(out));
  writeFileSync(out, writePng(sheet.raster));
  if (sheet.json) writeFileSync(out.replace(/\.png$/i, '') + '.json', JSON.stringify(sheet.json, null, 2));
  if (a.gif) {
    const bg = s.export.gifBackground === 'color' ? hexToRgbSafe(s.export.gifColor) : null;
    writeFileSync(a.gif, encodeGif(result.frames.map(f => f.raster), { delays: result.frames.map(f => f.duration), scale: s.export.gifScale, background: bg }));
  }
  if (a.framesDir) {
    mkdirSync(a.framesDir, { recursive: true });
    result.frames.forEach((f, i) => writeFileSync(join(a.framesDir, `frame_${String(i).padStart(3, '0')}.png`), writePng(f.raster)));
  }

  const flagged = result.detection.filter(d => d.flagged).length;
  const added = result.frames.filter(f => f.kind === 'inbetween').length;
  const painted = result.frames.filter(f => f.kind === 'painted').length;
  console.log(`${built.frames.length} frames in → ${result.frames.length} frames out  (${flagged} fast moves, ${added} in-betweens added, ${painted} frames painted)  ${ms} ms`);
  console.log(`Wrote ${out}${sheet.json ? ' + .json' : ''}${a.gif ? ` and ${a.gif}` : ''}`);
  if (a.report) {
    console.log('\nmove   method  distance  thickness  speed×thr  result');
    result.detection.forEach((d, i) => {
      const an = result.analyses[i];
      const n = built.frames.length;
      console.log(`${String(i).padStart(2)}→${String((i + 1) % n).padEnd(3)} ${an.method.padEnd(7)} ${an.score.toFixed(1).padStart(6)}px ${an.thickness.toFixed(1).padStart(8)}px ${d.level.toFixed(2).padStart(9)}  ${d.flagged ? 'SMEAR' : '-'}${d.override ? ` (forced ${d.override})` : ''}`);
    });
  }
}

main();
