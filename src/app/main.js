// App controller: state, loading, settings panels, preview player, timeline, per-move overrides, presets, export.
import {
  INPUT_SECTIONS, SMEAR_SECTIONS, EXPORT_FIELDS, PRESETS, normalizeSettings, applyPreset, setPath, getPath,
  isPresetKey, ALL_FIELDS, unflatten, flatten,
} from '../core/settings.js';
import { Raster, hexToRgb } from '../core/raster.js';
import { detectGrid, packSheet } from '../core/sheet.js';
import { buildFrames, buildSheet, naturalSort } from '../core/project.js';
import { encodeGif } from '../core/gif.js';
import { paletteToGpl } from '../core/palette.js';
import { buildSections, el } from './ui-settings.js';
import { Engine } from './engine.js';
import * as io from './io.js';

const $ = id => document.getElementById(id);
const LS = { settings: 'sprite-smear.settings.v1', presets: 'sprite-smear.presets.v1', ui: 'sprite-smear.ui.v1', preset: 'sprite-smear.preset.v1' };
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } },
};
const FRAME_KEYS = new Set(['input.sliceMode', 'input.frameW', 'input.frameH', 'input.cols', 'input.rows', 'input.frameCount',
  'input.skipEmpty', 'input.offsetX', 'input.offsetY', 'input.spacingX', 'input.spacingY', 'input.keyMode', 'input.keyColor', 'input.keyTolerance']);

const state = {
  settings: normalizeSettings(store.get(LS.settings, null)),
  presetId: store.get(LS.preset, 'balanced'),
  userPresets: store.get(LS.presets, []),
  sources: [],
  built: null,
  overrides: {},
  palette: null,          // { name, colors } when a palette file is loaded
  result: null,
  srcBitmaps: [],
  view: { mode: 'side', zoom: 0, bg: 'checker', motion: false, onion: false, speed: 1, explain: false, ...store.get(LS.ui, {}) },
  playing: true,
  clock: 0,
  cursor: 0,
  selectedMove: null,
};

// ------------------------------------------------------------------ helpers
let toastTimer = 0;
function toast(msg, isError = false) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.toggle('error', isError);
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), isError ? 6000 : 3000);
}
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const saveSettings = debounce(() => store.set(LS.settings, state.settings), 300);
const saveUi = () => store.set(LS.ui, state.view);
const stemOf = () => (state.sources[0]?.name || 'sprite').replace(/\.[^.]+$/, '');
const fw = () => (state.result ? state.result.frames[0].raster.width : state.built?.frames[0]?.width || 0);
const fh = () => (state.result ? state.result.frames[0].raster.height : state.built?.frames[0]?.height || 0);

// ------------------------------------------------------------------ engine
const engine = new Engine(onResult, msg => { $('busy').classList.add('hidden'); console.error(msg); toast('Processing failed: ' + msg.split('\n')[0], true); });

function requestProcess() {
  if (!state.built || state.built.frames.length < 2) return;
  $('busy').classList.remove('hidden');
  engine.process({
    settings: state.settings,
    overrides: state.overrides,
    palette: state.palette ? state.palette.colors : null,
    durations: state.built.durations,
  });
}
const requestProcessSoon = debounce(requestProcess, 40);

async function onResult(msg, moreComing) {
  const bitmaps = await Promise.all(msg.frames.map(f => io.rasterToBitmap(f.raster)));
  msg.frames.forEach((f, i) => { f.bitmap = bitmaps[i]; });
  const old = state.result;
  state.result = msg;
  if (old) old.frames.forEach(f => f.bitmap?.close?.());
  if (!moreComing) $('busy').classList.add('hidden');
  if (state.cursor >= msg.frames.length) state.cursor = 0;
  renderTimeline();
  renderStatus();
  renderPaletteBox();
  if (state.selectedMove !== null) renderPopover();
  player.dirty = true;
  $('btn-export').disabled = false;
}

// ------------------------------------------------------------------ loading
async function loadFiles(fileList, { append = false } = {}) {
  const files = [...fileList];
  const palettes = files.filter(f => /\.(gpl|pal|hex|txt)$/i.test(f.name));
  const settingsFiles = files.filter(f => /\.json$/i.test(f.name));
  const sprites = files.filter(f => /\.(png|gif|jpe?g|webp|bmp)$/i.test(f.name) || f.type.startsWith('image/'));
  for (const p of palettes) await loadPalette(p);
  for (const s of settingsFiles) await loadSettingsFile(s);
  if (!sprites.length) return;
  try {
    const byName = new Map(sprites.map(f => [f.name, f]));
    const ordered = naturalSort(sprites.map(f => f.name)).map(n => byName.get(n));
    let sources = await Promise.all(ordered.map(io.readSpriteFile));
    if (append && state.sources.length) {
      // more files from the same multi-selection: merge, dedupe by name, keep natural filename order
      const byName = new Map([...state.sources, ...sources].map(s => [s.name, s]));
      sources = naturalSort([...byName.keys()]).map(n => byName.get(n));
    }
    setSources(sources, true);
  } catch (err) {
    console.error(err);
    toast('Could not read that file: ' + err.message, true);
  }
}

async function loadSample(name) {
  const res = await fetch(`samples/${name}-sheet.png`);
  const blob = await res.blob();
  const raster = await io.decodeImageBlob(blob);
  setSources([{ name: `${name}-sheet.png`, kind: 'image', raster }], true);
}

function setSources(sources, fresh) {
  state.sources = sources;
  state.overrides = {};
  state.selectedMove = null;
  closePopover();
  const inp = state.settings.input;
  if (fresh) {
    if (sources.length === 1 && sources[0].kind === 'image') {
      const g = detectGrid(sources[0].raster);
      Object.assign(inp, { sliceMode: 'size', frameW: g.frameW, frameH: g.frameH, frameCount: 0, offsetX: 0, offsetY: 0, spacingX: 0, spacingY: 0 });
      if (!g.confident) toast('The sheet has no transparency, so the frame size is a guess. Check the grid, or set a background color under Background.');
      if (inp.timing === 'source') inp.timing = 'fps';
    } else if (sources.some(s => s.kind === 'gif')) {
      inp.timing = 'source';
    }
    state.cursor = 0; state.clock = 0;
  }
  inputUi.refresh();
  rebuildFrames();
}

function rebuildFrames(framesChanged = true) {
  if (!state.sources.length) {
    state.built = null; state.result = null;
    renderSource(); renderTimeline(); renderStatus();
    $('empty').classList.remove('hidden');
    $('btn-export').disabled = true;
    player.dirty = true;
    return;
  }
  $('empty').classList.add('hidden');
  const built = buildFrames(state.sources, state.settings);
  state.built = built;
  if (framesChanged) {
    state.srcBitmaps.forEach(b => b.close?.());
    state.srcBitmaps = [];
    Promise.all(built.frames.map(io.rasterToBitmap)).then(b => { state.srcBitmaps = b; player.dirty = true; });
    engine.setFrames(built.frames, built.durations);
  }
  renderSource();
  if (built.frames.length < 2) {
    state.result = null;
    renderTimeline(); renderStatus();
    toast('Only one frame found. Check the frame size.', true);
    return;
  }
  requestProcess();
}

async function loadPalette(file) {
  try {
    const colors = await io.readPaletteFile(file);
    if (!colors.length) throw new Error('no colors found');
    state.palette = { name: file.name, colors };
    toast(`Palette loaded: ${file.name} (${colors.length} colors)`);
    renderPaletteBox();
    requestProcess();
  } catch (err) {
    toast('Could not read palette: ' + err.message, true);
  }
}

async function loadSettingsFile(file) {
  try {
    const data = JSON.parse(await file.text());
    state.settings = normalizeSettings(state.settings, data.settings || data);
    if (data.overrides && typeof data.overrides === 'object') state.overrides = data.overrides;
    if (Array.isArray(data.palette) && data.palette.length) state.palette = { name: data.paletteName || 'from settings', colors: data.palette };
    afterSettingsReplaced(true);
    toast('Settings loaded');
  } catch (err) {
    toast('Could not read settings: ' + err.message, true);
  }
}

// ------------------------------------------------------------------ settings panels
function onSetting(key, value) {
  setPath(state.settings, key, value);
  saveSettings();
  inputUi.refresh(); smearUi.refresh();
  if (isPresetKey(key)) markPresetEdited();
  if (key.startsWith('input.')) rebuildFrames(FRAME_KEYS.has(key));
  else requestProcessSoon();
}

function resetSection(sec) {
  const defaults = normalizeSettings();
  for (const f of sec.fields) setPath(state.settings, f.key, getPath(defaults, f.key));
  if (sec.toggleKey) setPath(state.settings, sec.toggleKey, getPath(defaults, sec.toggleKey));
  afterSettingsReplaced(sec.fields.some(f => f.key.startsWith('input.')));
}

function afterSettingsReplaced(inputChanged) {
  saveSettings();
  inputUi.refresh(); smearUi.refresh();
  markPresetEdited();
  if (inputChanged) rebuildFrames(true); else requestProcess();
}

const inputUi = buildSections($('input-sections'), INPUT_SECTIONS, {
  get: () => state.settings, set: onSetting, resetSection, storageKey: 'sprite-smear.open.input',
});
const smearUi = buildSections($('smear-sections'), SMEAR_SECTIONS, {
  get: () => state.settings, set: onSetting, resetSection, storageKey: 'sprite-smear.open.smear',
});

// Palette box inside the Palette section
const palBox = el('div', { class: 'pal-box' });
smearUi.sectionEls.find(x => x.sec.id === 'palette').details.querySelector('.section-body').prepend(palBox);
function renderPaletteBox() {
  palBox.innerHTML = '';
  const colors = state.palette ? state.palette.colors : state.result?.palette || [];
  const info = state.palette ? `Loaded <b>${state.palette.name}</b>: ${colors.length} colors`
    : colors.length ? `From your sprite: ${colors.length} colors` : 'Read from your sprite once loaded.';
  const p = el('div', { class: 'pal-info' }); p.innerHTML = info;
  const sw = el('div', { class: 'swatches' });
  for (const c of colors.slice(0, 256)) {
    const i = el('i', { title: '#' + c.map(v => v.toString(16).padStart(2, '0')).join('') });
    i.style.background = `rgb(${c[0]},${c[1]},${c[2]})`;
    sw.append(i);
  }
  const btns = el('div', { class: 'pal-buttons' },
    el('button', { class: 'btn small', text: 'Load palette…', title: 'GIMP .gpl, JASC .pal, .hex, Paint.NET .txt, or an image of swatches', onclick: () => $('palette-input').click() }),
    state.palette ? el('button', { class: 'btn small ghost', text: 'Use sprite colors', onclick: () => { state.palette = null; renderPaletteBox(); requestProcess(); } }) : null,
    colors.length ? el('button', {
      class: 'btn small ghost', text: 'Save .gpl', title: 'Save this palette as a GIMP/Aseprite palette file',
      onclick: async () => { const where = await io.saveFile({ title: 'Save palette', name: `${stemOf()}.gpl`, data: new TextEncoder().encode(paletteToGpl(colors, stemOf())), type: 'text/plain', filters: [{ name: 'GIMP palette', extensions: ['gpl'] }] }); if (where) toast('Saved palette'); },
    }) : null,
  );
  palBox.append(p, sw, btns);
}

// ------------------------------------------------------------------ presets
function allPresets() { return [...PRESETS, ...state.userPresets]; }
function renderPresetSelect(edited = false) {
  const sel = $('preset-select');
  sel.innerHTML = '';
  const g1 = el('optgroup', { label: 'Built-in' });
  for (const p of PRESETS) g1.append(el('option', { value: p.id, text: p.name, title: p.description }));
  sel.append(g1);
  if (state.userPresets.length) {
    const g2 = el('optgroup', { label: 'Yours' });
    for (const p of state.userPresets) g2.append(el('option', { value: p.id, text: p.name }));
    sel.append(g2);
  }
  sel.value = allPresets().some(p => p.id === state.presetId) ? state.presetId : 'balanced';
  const opt = sel.selectedOptions[0];
  if (opt && edited) opt.textContent += ' (edited)';
  $('btn-delete-preset').classList.toggle('hidden', !state.presetId.startsWith('user-'));
  const p = allPresets().find(x => x.id === sel.value);
  sel.title = p?.description ? `${p.description}` : 'Start from a ready-made look.';
}
function presetMatches() {
  const p = allPresets().find(x => x.id === state.presetId);
  if (!p) return false;
  const expect = applyPreset(state.settings, p);
  return ALL_FIELDS.every(f => !isPresetKey(f.key) || getPath(expect, f.key) === getPath(state.settings, f.key));
}
function markPresetEdited() { renderPresetSelect(!presetMatches()); }

$('preset-select').addEventListener('change', e => {
  const p = allPresets().find(x => x.id === e.target.value);
  if (!p) return;
  state.presetId = p.id;
  store.set(LS.preset, p.id);
  state.settings = applyPreset(state.settings, p);
  saveSettings();
  inputUi.refresh(); smearUi.refresh();
  renderPresetSelect(false);
  requestProcess();
});
$('btn-save-preset').addEventListener('click', () => {
  $('preset-name').value = '';
  openModal('modal-name');
  setTimeout(() => $('preset-name').focus(), 30);
});
function savePresetNamed() {
  const name = $('preset-name').value.trim();
  if (!name) { $('preset-name').focus(); return; }
  const flat = Object.fromEntries(Object.entries(flatten(state.settings)).filter(([k]) => isPresetKey(k)));
  const preset = { id: 'user-' + Date.now(), name, description: 'Your preset', values: unflatten(flat) };
  state.userPresets.push(preset);
  store.set(LS.presets, state.userPresets);
  state.presetId = preset.id;
  store.set(LS.preset, preset.id);
  renderPresetSelect(false);
  closeModals();
  toast(`Saved preset "${name}"`);
}
$('preset-name-ok').addEventListener('click', savePresetNamed);
$('preset-name').addEventListener('keydown', e => { if (e.key === 'Enter') savePresetNamed(); });
$('btn-delete-preset').addEventListener('click', () => {
  state.userPresets = state.userPresets.filter(p => p.id !== state.presetId);
  store.set(LS.presets, state.userPresets);
  state.presetId = 'balanced';
  store.set(LS.preset, 'balanced');
  renderPresetSelect(!presetMatches());
  toast('Preset deleted');
});

// ------------------------------------------------------------------ source preview
function renderSource() {
  const cv = $('source-canvas'), box = $('source-box');
  const info = $('source-info');
  if (!state.built || !state.sources.length) {
    cv.width = cv.height = 0; info.textContent = ''; $('source-empty').classList.remove('hidden');
    $('btn-detect').disabled = true;
    return;
  }
  $('source-empty').classList.add('hidden');
  const b = state.built;
  let img, rects;
  if (b.mode === 'sheet') { img = state.sources[0].raster; rects = b.rects; }
  else {
    const cols = Math.ceil(Math.sqrt(b.frames.length));
    const pk = packSheet(b.frames, { columns: cols });
    img = pk.raster; rects = pk.rects;
  }
  $('btn-detect').disabled = b.mode !== 'sheet';
  $('input-sections').classList.toggle('not-sheet', b.mode !== 'sheet');
  const maxW = box.clientWidth - 4 || 260, maxH = 250;
  let scale = Math.min(maxW / img.width, maxH / img.height);
  scale = scale >= 1 ? Math.floor(scale) : scale;
  const W = Math.max(1, Math.round(img.width * scale)), H = Math.max(1, Math.round(img.height * scale));
  const dpr = window.devicePixelRatio || 1;
  cv.width = W * dpr; cv.height = H * dpr; cv.style.width = W + 'px'; cv.style.height = H + 'px';
  const g = cv.getContext('2d');
  g.imageSmoothingEnabled = false;
  const tmp = new OffscreenCanvas(img.width, img.height);
  tmp.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
  g.drawImage(tmp, 0, 0, W * dpr, H * dpr);
  g.strokeStyle = 'rgba(255,181,71,.85)';
  g.lineWidth = 1;
  g.font = `${Math.round(9 * dpr)}px system-ui`;
  g.fillStyle = 'rgba(255,181,71,.95)';
  const s = scale * dpr;
  rects.forEach((r, i) => {
    g.strokeRect(Math.round(r.x * s) + 0.5, Math.round(r.y * s) + 0.5, Math.round(r.w * s) - 1, Math.round(r.h * s) - 1);
    if (r.w * s > 18 * dpr && r.h * s > 14 * dpr) g.fillText(String(i), r.x * s + 3 * dpr, r.y * s + 10 * dpr);
  });
  const f0 = b.frames[0];
  const name = state.sources.length === 1 ? state.sources[0].name : `${state.sources.length} files`;
  const timing = state.settings.input.timing === 'source' && b.mode !== 'sheet' ? 'GIF timing' : state.settings.input.timing === 'ms' ? `${state.settings.input.frameMs} ms/frame` : `${state.settings.input.fps} fps`;
  info.innerHTML = `<b>${name}</b> · ${b.frames.length} frames of ${f0.width}×${f0.height} · ${timing}`;
}
$('btn-detect').addEventListener('click', () => {
  if (state.sources.length !== 1 || state.sources[0].kind !== 'image') return;
  const g = detectGrid(state.sources[0].raster);
  Object.assign(state.settings.input, { sliceMode: 'size', frameW: g.frameW, frameH: g.frameH, offsetX: 0, offsetY: 0, spacingX: 0, spacingY: 0 });
  saveSettings(); inputUi.refresh(); rebuildFrames(true);
  toast(`Detected ${g.cols}×${g.rows} frames of ${g.frameW}×${g.frameH}`);
});
$('btn-clear').addEventListener('click', () => { state.sources = []; state.overrides = {}; closePopover(); rebuildFrames(true); });

// ------------------------------------------------------------------ status
function renderStatus() {
  const st = $('status');
  if (!state.built) { st.textContent = 'No sprites loaded'; return; }
  if (!state.result) { st.textContent = `${state.built.frames.length} frame(s)`; return; }
  const r = state.result;
  const fast = r.detection.filter(d => d.flagged).length;
  const ib = r.frames.filter(f => f.kind === 'inbetween').length;
  const painted = r.frames.filter(f => f.kind === 'painted').length;
  const parts = [`<b>${state.built.frames.length}</b> → <b>${r.frames.length}</b> frames`, `<b>${fast}</b> fast move${fast === 1 ? '' : 's'}`];
  if (ib) parts.push(`${ib} added`);
  if (painted) parts.push(`${painted} painted`);
  parts.push(`${r.ms} ms`);
  st.innerHTML = parts.join(' · ');
  if (!fast) st.innerHTML += ' · <span title="Raise Sensitivity, or click a speed bar in the timeline to force a smear">no smears: try raising Sensitivity</span>';
}

// ------------------------------------------------------------------ player
const player = {
  dirty: true, lastO: -1, lastR: -1, lastT: performance.now(),
  frameAt(list, clock) {
    const total = list.reduce((s, f) => s + f.duration, 0);
    if (!total) return 0;
    let t = clock % total;
    for (let i = 0; i < list.length; i++) { if (t < list[i].duration) return i; t -= list[i].duration; }
    return list.length - 1;
  },
};

function zoomFor(holder, w, h) {
  if (state.view.zoom > 0) return state.view.zoom;
  const z = Math.floor(Math.min((holder.clientWidth - 16) / w, (holder.clientHeight - 16) / h));
  return Math.max(1, Math.min(z, 16));
}

function drawViewer(canvas, bitmap, under, z, margin, overlay) {
  const W = fw(), H = fh();
  const dpr = window.devicePixelRatio || 1;
  const cw = W * z, ch = H * z;
  if (canvas.width !== cw * dpr || canvas.height !== ch * dpr) {
    canvas.width = cw * dpr; canvas.height = ch * dpr;
    canvas.style.width = cw + 'px'; canvas.style.height = ch + 'px';
  }
  const g = canvas.getContext('2d');
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, canvas.width, canvas.height);
  g.imageSmoothingEnabled = false;
  const s = z * dpr;
  if (under) { g.globalAlpha = 0.28; g.drawImage(under.bmp, under.off * s, under.off * s, under.bmp.width * s, under.bmp.height * s); g.globalAlpha = 1; }
  if (bitmap) g.drawImage(bitmap, margin * s, margin * s, bitmap.width * s, bitmap.height * s);
  if (overlay) overlay(g, s);
}

function drawArrows(g, s, an, flagged) {
  if (!an || !an.vectors) return;
  g.lineWidth = Math.max(1.5, s * 0.25);
  g.strokeStyle = flagged ? '#ffb547' : 'rgba(200,200,220,.75)';
  g.fillStyle = g.strokeStyle;
  for (const v of an.vectors) {
    const len = Math.hypot(v.dx, v.dy);
    if (len < 0.5) continue;
    const x1 = (v.x + 0.5) * s, y1 = (v.y + 0.5) * s, x0 = x1 - v.dx * s, y0 = y1 - v.dy * s;
    g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
    const a = Math.atan2(v.dy, v.dx), hl = Math.min(10, 4 + s);
    g.beginPath(); g.moveTo(x1, y1);
    g.lineTo(x1 - hl * Math.cos(a - 0.45), y1 - hl * Math.sin(a - 0.45));
    g.lineTo(x1 - hl * Math.cos(a + 0.45), y1 - hl * Math.sin(a + 0.45));
    g.fill();
  }
}

function tick(now) {
  const dt = Math.min(250, now - player.lastT);
  player.lastT = now;
  const r = state.result, b = state.built;
  if (r && b && state.srcBitmaps.length === b.frames.length) {
    let ri, oi;
    if (state.playing) {
      state.clock += dt * state.view.speed;
      ri = player.frameAt(r.frames, state.clock);
      oi = player.frameAt(b.durations.map(d => ({ duration: d })), state.clock);
      state.cursor = ri;
    } else {
      ri = Math.min(state.cursor, r.frames.length - 1);
      oi = r.frames[ri].source;
    }
    if (player.dirty || ri !== player.lastR || oi !== player.lastO) {
      player.dirty = false; player.lastR = ri; player.lastO = oi;
      const m = r.margin || 0;
      const z = zoomFor($('viewer-result').querySelector('.canvas-holder'), fw(), fh());
      const n = b.frames.length, T = r.detection.length;
      const into = oi > 0 ? oi - 1 : (T === n ? n - 1 : -1);
      drawViewer($('cv-original'), state.srcBitmaps[oi], null, z, m,
        state.view.motion && into >= 0 ? (g, s) => drawArrows(g, s, r.analyses[into], r.detection[into].flagged) : null);
      const prev = state.view.onion ? r.frames[(ri - 1 + r.frames.length) % r.frames.length] : null;
      drawViewer($('cv-result'), r.frames[ri].bitmap, prev ? { bmp: prev.bitmap, off: 0 } : null, z, 0, null);
      const f = r.frames[ri];
      const kind = f.kind === 'inbetween' ? ' · added' : f.kind === 'painted' ? ' · painted' : '';
      $('lbl-result').textContent = `${ri + 1}/${r.frames.length} · ${Math.round(f.duration)} ms${kind}`;
      $('lbl-original').textContent = `${oi + 1}/${n} · ${Math.round(b.durations[oi])} ms`;
      highlightTimeline(ri);
    }
  } else if (player.dirty) {
    player.dirty = false;
    for (const id of ['cv-original', 'cv-result']) { const c = $(id); c.width = c.height = 0; }
    $('lbl-result').textContent = ''; $('lbl-original').textContent = '';
  }
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);
new ResizeObserver(() => { player.dirty = true; }).observe($('stage'));

function setPlaying(p) {
  state.playing = p;
  $('btn-play').textContent = p ? '❚❚' : '▶';
  $('btn-play').title = p ? 'Pause (Space)' : 'Play (Space)';
  if (p && state.result) {
    // resume from the frame being shown
    let t = 0; for (let i = 0; i < state.cursor; i++) t += state.result.frames[i].duration;
    state.clock = t;
  }
  player.dirty = true;
}
function step(d) {
  if (!state.result) return;
  setPlaying(false);
  const n = state.result.frames.length;
  state.cursor = (state.cursor + d + n) % n;
  player.dirty = true;
}
$('btn-play').addEventListener('click', () => setPlaying(!state.playing));
$('btn-prev').addEventListener('click', () => step(-1));
$('btn-next').addEventListener('click', () => step(1));

function applyView() {
  const v = state.view;
  $('stage').className = `stage view-${v.mode} bg-${v.bg}`;
  for (const b of $('view-mode').querySelectorAll('button')) b.classList.toggle('on', b.dataset.v === v.mode);
  $('zoom').value = String(v.zoom); $('bg').value = v.bg; $('play-speed').value = String(v.speed);
  $('show-motion').checked = v.motion; $('show-onion').checked = v.onion; $('explain').checked = v.explain;
  document.body.classList.toggle('explain', v.explain);
  saveUi();
  player.dirty = true;
}
$('view-mode').addEventListener('click', e => { const v = e.target.dataset.v; if (v) { state.view.mode = v; applyView(); } });
$('zoom').addEventListener('change', e => { state.view.zoom = +e.target.value; applyView(); });
$('bg').addEventListener('change', e => { state.view.bg = e.target.value; applyView(); });
$('play-speed').addEventListener('change', e => { state.view.speed = +e.target.value; applyView(); });
$('show-motion').addEventListener('change', e => { state.view.motion = e.target.checked; applyView(); });
$('show-onion').addEventListener('change', e => { state.view.onion = e.target.checked; applyView(); });
$('explain').addEventListener('change', e => { state.view.explain = e.target.checked; applyView(); });

// ------------------------------------------------------------------ timeline
let tlFrames = [];
function thumb(raster, h) {
  const s = Math.min(3, h / raster.height);
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(raster.width * s)); c.height = Math.max(1, Math.round(raster.height * s));
  const g = c.getContext('2d'); g.imageSmoothingEnabled = false;
  const tmp = new OffscreenCanvas(raster.width, raster.height);
  tmp.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(raster.data), raster.width, raster.height), 0, 0);
  g.drawImage(tmp, 0, 0, c.width, c.height);
  return c;
}

function renderTimeline() {
  const tl = $('timeline');
  tl.innerHTML = '';
  tlFrames = [];
  const r = state.result;
  if (!r || !state.built) return;
  const T = r.detection.length;
  const TH = 56;
  r.frames.forEach((f, idx) => {
    const fe = el('div', { class: `tl-frame ${f.kind}`, title: f.kind === 'inbetween' ? `Added in-between (move ${f.source}→${(f.source + 1) % state.built.frames.length})` : f.kind === 'painted' ? `Frame ${f.source} with smear painted on` : `Frame ${f.source}` });
    fe.append(thumb(f.raster, TH), el('div', { class: 'cap', text: `${f.kind === 'inbetween' ? '+' : f.source} · ${Math.round(f.duration)}` }));
    fe.addEventListener('click', () => { setPlaying(false); state.cursor = idx; player.dirty = true; });
    tl.append(fe);
    tlFrames[idx] = fe;
    // after the source/painted frame of index i, place the move chip for i → i+1
    if (f.kind !== 'inbetween' && f.source < T) tl.append(moveChip(f.source));
  });
  highlightTimeline(state.cursor);
}

function moveChip(i) {
  const d = state.result.detection[i];
  const n = state.built.frames.length;
  const cls = ['tl-move'];
  if (d.flagged) cls.push('fast');
  if (d.override === 'on') cls.push('forced');
  if (d.override === 'off') cls.push('skipped');
  if (state.selectedMove === i) cls.push('selected');
  const lvl = Math.max(0, d.level || 0);
  const chip = el('div', { class: cls.join(' '), 'data-move': i });
  const meter = el('div', { class: 'meter' });
  const fill = el('div', { class: 'fill' }); fill.style.height = Math.min(100, lvl * 50) + '%';
  meter.append(fill, el('div', { class: 'thr' }));
  chip.append(meter, el('div', { class: 'lvl', text: d.eligible ? lvl.toFixed(1) + '×' : '–' }));
  const an = state.result.analyses[i];
  chip.title = `Move ${i}→${(i + 1) % n}: ${an.score.toFixed(1)} px, ${lvl.toFixed(2)}× the threshold`
    + (d.override === 'on' ? ' · forced on' : d.override === 'off' ? ' · skipped' : d.flagged ? ' · smeared' : '') + '\nClick to adjust';
  chip.addEventListener('click', e => { e.stopPropagation(); openPopover(i, chip); });
  return chip;
}

function highlightTimeline(idx) {
  tlFrames.forEach((e, i) => e && e.classList.toggle('current', i === idx));
  const cur = tlFrames[idx];
  if (cur && state.playing === false) cur.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

// ------------------------------------------------------------------ per-move popover
function openPopover(i, anchor) {
  state.selectedMove = i;
  renderPopover(anchor);
  document.querySelectorAll('.tl-move').forEach(c => c.classList.toggle('selected', +c.dataset.move === i));
}
function closePopover() {
  state.selectedMove = null;
  $('popover').classList.add('hidden');
  document.querySelectorAll('.tl-move.selected').forEach(c => c.classList.remove('selected'));
}
function setOverride(i, patch) {
  const cur = { mode: 'auto', strength: 1, angle: null, inbetweens: null, ...(state.overrides[i] || {}) };
  Object.assign(cur, patch);
  const isDefault = cur.mode === 'auto' && +cur.strength === 1 && cur.angle === null && !cur.inbetweens;
  if (isDefault) delete state.overrides[i]; else state.overrides[i] = cur;
  requestProcessSoon();
}

function renderPopover(anchor) {
  const i = state.selectedMove;
  const r = state.result;
  if (i === null || !r || i >= r.detection.length) { closePopover(); return; }
  const pop = $('popover');
  const d = r.detection[i], an = r.analyses[i];
  const n = state.built.frames.length;
  const ov = { mode: 'auto', strength: 1, angle: null, inbetweens: null, ...(state.overrides[i] || {}) };
  const methodName = { whole: 'whole sprite', parts: 'moving parts', region: 'changed area', arc: 'curved swing' }[an.method] || an.method;
  const autoText = !d.eligible ? 'too small to smear' : d.auto ? 'fast: smeared automatically' : 'below the threshold';
  pop.innerHTML = '';
  pop.append(
    el('h4', { text: `Move ${i} → ${(i + 1) % n}` }),
    el('div', { class: 'pop-info', text: `Moved ${an.score.toFixed(1)} px (${methodName}), ${Math.max(0, d.level).toFixed(2)}× the threshold: ${autoText}.` }),
  );
  const seg = el('div', { class: 'seg' });
  for (const [v, label, tip] of [['auto', 'Auto', 'Follow the detection settings'], ['on', 'Smear', 'Always smear this move'], ['off', 'Skip', 'Never smear this move']]) {
    const b = el('button', { class: ov.mode === v ? 'on' : '', text: label, title: tip });
    b.addEventListener('click', () => { setOverride(i, { mode: v }); renderPopover(); });
    seg.append(b);
  }
  pop.append(seg);

  const strength = el('input', { type: 'range', min: 0, max: 3, step: 0.05, value: ov.strength });
  const sv = el('span', { class: 'val', text: (+ov.strength).toFixed(2) + '×' });
  strength.addEventListener('input', () => { sv.textContent = (+strength.value).toFixed(2) + '×'; setOverride(i, { strength: +strength.value }); });
  pop.append(el('div', { class: 'pfield', title: 'Multiplies the length of every effect for this move only' }, el('span', { text: 'Strength' }), strength, sv));

  const autoAngle = Math.round(Math.atan2(an.dir.y, an.dir.x) * 180 / Math.PI);
  const hasAngle = ov.angle !== null && ov.angle !== undefined;
  const dirCb = el('input', { type: 'checkbox' }); dirCb.checked = hasAngle;
  const angle = el('input', { type: 'range', min: -180, max: 180, step: 1, value: hasAngle ? ov.angle : autoAngle });
  angle.disabled = !hasAngle;
  const av = el('span', { class: 'val', text: (hasAngle ? ov.angle : autoAngle) + '°' });
  const dial = el('canvas', { class: 'dial', width: 88, height: 88 });
  const drawDial = a => {
    const g = dial.getContext('2d'); g.clearRect(0, 0, 88, 88);
    g.strokeStyle = '#4b4868'; g.lineWidth = 2; g.beginPath(); g.arc(44, 44, 38, 0, Math.PI * 2); g.stroke();
    const rad = a * Math.PI / 180;
    g.strokeStyle = dirCb.checked ? '#ffb547' : '#9a97b0'; g.fillStyle = g.strokeStyle; g.lineWidth = 4;
    g.beginPath(); g.moveTo(44 - Math.cos(rad) * 26, 44 - Math.sin(rad) * 26); g.lineTo(44 + Math.cos(rad) * 26, 44 + Math.sin(rad) * 26); g.stroke();
    g.beginPath(); g.arc(44 + Math.cos(rad) * 28, 44 + Math.sin(rad) * 28, 6, 0, Math.PI * 2); g.fill();
  };
  drawDial(+angle.value);
  dirCb.addEventListener('change', () => {
    angle.disabled = !dirCb.checked;
    setOverride(i, { angle: dirCb.checked ? +angle.value : null });
    drawDial(+angle.value);
  });
  angle.addEventListener('input', () => { av.textContent = angle.value + '°'; drawDial(+angle.value); setOverride(i, { angle: +angle.value }); });
  pop.append(
    el('div', { class: 'pfield', title: 'Replace the measured direction. 0° = right, 90° = down.' },
      el('label', { class: 'check' }, dirCb, el('span', { text: 'Direction' })), angle, av),
    el('div', { class: 'dirrow' }, dial, el('span', { class: 'pop-info', text: 'Arrow points the way the sprite moves. Tick "Direction" to override it.' })),
  );

  const ibSel = el('select');
  ibSel.append(el('option', { value: '', text: `Default (${state.settings.output.inbetweens})` }));
  for (let k = 1; k <= 6; k++) ibSel.append(el('option', { value: String(k), text: String(k) }));
  ibSel.value = ov.inbetweens ? String(ov.inbetweens) : '';
  ibSel.addEventListener('change', () => setOverride(i, { inbetweens: ibSel.value ? +ibSel.value : null }));
  if (state.settings.output.mode !== 'paint') pop.append(el('div', { class: 'pfield', title: 'Number of in-between frames for this move' }, el('span', { text: 'In-betweens' }), ibSel, el('span')));

  pop.append(el('div', { class: 'pop-actions' },
    el('button', { class: 'btn small ghost', text: 'Reset this move', onclick: () => { delete state.overrides[i]; requestProcess(); renderPopover(); } }),
    el('button', { class: 'btn small', text: 'Done', onclick: closePopover }),
  ));
  pop.classList.remove('hidden');
  const a = anchor || document.querySelector(`.tl-move[data-move="${i}"]`);
  if (a) {
    const rc = a.getBoundingClientRect(), pw = pop.offsetWidth, ph = pop.offsetHeight;
    const x = Math.min(window.innerWidth - pw - 8, Math.max(8, rc.left + rc.width / 2 - pw / 2));
    const y = Math.max(8, rc.top - ph - 8);
    pop.style.left = x + 'px'; pop.style.top = y + 'px';
  }
}
document.addEventListener('mousedown', e => {
  if (!$('popover').classList.contains('hidden') && !$('popover').contains(e.target) && !e.target.closest('.tl-move')) closePopover();
});

// ------------------------------------------------------------------ modals & export
function openModal(id) { $('modal-back').classList.remove('hidden'); $(id).classList.remove('hidden'); }
function closeModals() { $('modal-back').classList.add('hidden'); document.querySelectorAll('.modal').forEach(m => m.classList.add('hidden')); }
$('modal-back').addEventListener('click', closeModals);
document.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', closeModals));

const exportUi = buildSections($('export-fields'), [{ id: 'export', title: 'Options', open: true, fields: EXPORT_FIELDS }], {
  get: () => state.settings,
  set: (k, v) => { setPath(state.settings, k, v); saveSettings(); exportUi.refresh(); renderExportSummary(); },
  storageKey: 'sprite-smear.open.export',
});

function renderExportSummary() {
  const r = state.result;
  if (!r) return;
  const sheet = buildSheet(r, state.settings, state.built);
  const total = r.frames.reduce((s, f) => s + f.duration, 0);
  $('export-summary').innerHTML = `<b>${r.frames.length}</b> frames of <b>${fw()}×${fh()}</b> → sheet <b>${sheet.raster.width}×${sheet.raster.height}</b> (${sheet.columns} column${sheet.columns === 1 ? '' : 's'}) · ${(total / 1000).toFixed(2)} s per loop`;
  return sheet;
}
function openExport() {
  if (!state.result) { toast('Load a sprite first'); return; }
  exportUi.refresh();
  renderExportSummary();
  $('export-msg').textContent = '';
  openModal('modal-export');
}
const exportMsg = (where, what) => { $('export-msg').textContent = where ? `Saved ${what} → ${where}` : 'Cancelled'; if (where) toast(`Saved ${what}`); };

$('exp-sheet').addEventListener('click', async () => {
  const name = `${stemOf()}-smeared.png`;
  const sheet = buildSheet(state.result, state.settings, state.built, name);
  const png = await io.encodePng(sheet.raster);
  const sidecars = sheet.json ? [{ ext: '.json', data: new TextEncoder().encode(JSON.stringify(sheet.json, null, 2)), type: 'application/json' }] : [];
  const where = await io.saveFile({ title: 'Save sprite sheet', name, data: png, type: 'image/png', filters: [{ name: 'PNG image', extensions: ['png'] }], sidecars });
  exportMsg(where, sheet.json ? 'sprite sheet + JSON' : 'sprite sheet');
});
$('exp-gif').addEventListener('click', async () => {
  const s = state.settings.export;
  const bg = s.gifBackground === 'color' ? hexToRgb(s.gifColor) : null;
  const data = encodeGif(state.result.frames.map(f => f.raster), { delays: state.result.frames.map(f => f.duration), scale: s.gifScale, background: bg });
  const where = await io.saveFile({ title: 'Save GIF', name: `${stemOf()}-smeared.gif`, data, type: 'image/gif', filters: [{ name: 'GIF image', extensions: ['gif'] }] });
  exportMsg(where, 'GIF');
});
$('exp-frames').addEventListener('click', async () => {
  const files = [];
  for (let i = 0; i < state.result.frames.length; i++) {
    files.push({ name: `${stemOf()}_${String(i).padStart(3, '0')}.png`, data: await io.encodePng(state.result.frames[i].raster) });
  }
  const where = await io.saveFolder({ title: 'Choose a folder for the frames', files });
  exportMsg(where, `${files.length} frames`);
});
async function saveSettingsFile() {
  const data = { app: 'sprite-smear', version: 1, settings: state.settings, overrides: state.overrides, palette: state.palette?.colors || null, paletteName: state.palette?.name || null };
  const where = await io.saveFile({ title: 'Save settings', name: `${stemOf()}-smear-settings.json`, data: new TextEncoder().encode(JSON.stringify(data, null, 2)), type: 'application/json', filters: [{ name: 'Settings', extensions: ['json'] }] });
  if ($('modal-export').classList.contains('hidden')) { if (where) toast('Settings saved'); } else exportMsg(where, 'settings');
}
$('exp-settings').addEventListener('click', saveSettingsFile);

// ------------------------------------------------------------------ inputs, drag & drop, keys, menu
$('btn-open').addEventListener('click', () => $('file-input').click());
$('btn-open-2').addEventListener('click', () => $('file-input').click());
$('btn-export').addEventListener('click', openExport);
$('btn-help').addEventListener('click', () => openModal('modal-help'));
$('file-input').addEventListener('change', e => { loadFiles(e.target.files); e.target.value = ''; });
$('palette-input').addEventListener('change', e => { if (e.target.files[0]) loadPalette(e.target.files[0]); e.target.value = ''; });
$('settings-input').addEventListener('change', e => { if (e.target.files[0]) loadSettingsFile(e.target.files[0]); e.target.value = ''; });
document.querySelectorAll('[data-sample]').forEach(b => b.addEventListener('click', () => loadSample(b.dataset.sample)));

let dragDepth = 0;
window.addEventListener('dragenter', e => { if (e.dataTransfer?.types?.includes('Files')) { dragDepth++; $('drop-overlay').classList.remove('hidden'); } });
window.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) $('drop-overlay').classList.add('hidden'); });
window.addEventListener('dragover', e => e.preventDefault());
window.addEventListener('drop', e => {
  e.preventDefault(); dragDepth = 0; $('drop-overlay').classList.add('hidden');
  if (e.dataTransfer?.files?.length) loadFiles(e.dataTransfer.files);
});

function command(cmd) {
  switch (cmd) {
    case 'open': $('file-input').click(); break;
    case 'export': openExport(); break;
    case 'help': openModal('modal-help'); break;
    case 'play': setPlaying(!state.playing); break;
    case 'save-settings': saveSettingsFile(); break;
    case 'load-settings': $('settings-input').click(); break;
  }
}
io.onMenu(command);
io.onOpenFiles((files, append) => loadFiles(files, { append }));

window.addEventListener('keydown', e => {
  if (e.key === 'Escape') { closePopover(); closeModals(); return; }
  const tag = (e.target.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'select' || tag === 'textarea') return;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 'o') { e.preventDefault(); command('open'); return; }
  if (mod && e.key.toLowerCase() === 'e') { e.preventDefault(); command('export'); return; }
  if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); command('save-settings'); return; }
  if (mod) return;
  switch (e.key) {
    case ' ': e.preventDefault(); setPlaying(!state.playing); break;
    case 'ArrowLeft': e.preventDefault(); step(-1); break;
    case 'ArrowRight': e.preventDefault(); step(1); break;
    case '1': state.view.mode = 'side'; applyView(); break;
    case '2': state.view.mode = 'result'; applyView(); break;
    case '3': state.view.mode = 'original'; applyView(); break;
    case '+': case '=': state.view.zoom = Math.min(16, (state.view.zoom || zoomFor($('viewer-result').querySelector('.canvas-holder'), fw() || 1, fh() || 1)) + 1); applyView(); break;
    case '-': state.view.zoom = Math.max(1, (state.view.zoom || zoomFor($('viewer-result').querySelector('.canvas-holder'), fw() || 1, fh() || 1)) - 1); applyView(); break;
    case 'm': case 'M': state.view.motion = !state.view.motion; applyView(); break;
    case 'o': case 'O': state.view.onion = !state.view.onion; applyView(); break;
    case 'F1': case '?': e.preventDefault(); command('help'); break;
  }
});

// ------------------------------------------------------------------ start
renderPresetSelect(!presetMatches());
applyView();
renderPaletteBox();
rebuildFrames(true);
window.__smear = { state, loadSample, command }; // handy for debugging from DevTools
