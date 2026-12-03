// Slicing sprite sheets into frames, auto-detecting the grid, background keying and packing output sheets.
import { Raster, crop, isEmpty, blit, ALPHA_CUTOFF } from './raster.js';

/** Resolve the grid geometry from input settings. */
export function gridGeometry(img, inp) {
  const ox = inp.offsetX || 0, oy = inp.offsetY || 0;
  const sx = inp.spacingX || 0, sy = inp.spacingY || 0;
  let fw, fh, cols, rows;
  if (inp.sliceMode === 'count') {
    cols = Math.max(1, inp.cols | 0);
    rows = Math.max(1, inp.rows | 0);
    fw = Math.max(1, Math.floor((img.width - ox - sx * (cols - 1)) / cols));
    fh = Math.max(1, Math.floor((img.height - oy - sy * (rows - 1)) / rows));
  } else {
    fw = Math.max(1, Math.min(inp.frameW | 0 || img.width, img.width));
    fh = Math.max(1, Math.min(inp.frameH | 0 || img.height, img.height));
    cols = Math.max(1, Math.floor((img.width - ox + sx) / (fw + sx)));
    rows = Math.max(1, Math.floor((img.height - oy + sy) / (fh + sy)));
  }
  return { fw, fh, cols, rows, ox, oy, sx, sy };
}

/** Slice an image into frames (row-major). Returns { frames, rects, geometry }. */
export function sliceSheet(img, inp) {
  const g = gridGeometry(img, inp);
  let frames = [], rects = [];
  for (let r = 0; r < g.rows; r++) {
    for (let c = 0; c < g.cols; c++) {
      const x = g.ox + c * (g.fw + g.sx), y = g.oy + r * (g.fh + g.sy);
      frames.push(crop(img, x, y, g.fw, g.fh));
      rects.push({ x, y, w: g.fw, h: g.fh });
    }
  }
  ({ frames, rects } = dropEmpty(frames, rects, inp.skipEmpty || 'trailing'));
  const limit = inp.frameCount | 0;
  if (limit > 0 && frames.length > limit) { frames = frames.slice(0, limit); rects = rects.slice(0, limit); }
  return { frames, rects, geometry: g };
}

export function dropEmpty(frames, rects, mode) {
  if (mode === 'none') return { frames, rects };
  const empty = frames.map(isEmpty);
  if (mode === 'all') {
    return { frames: frames.filter((_, i) => !empty[i]), rects: rects ? rects.filter((_, i) => !empty[i]) : rects };
  }
  let end = frames.length;
  while (end > 1 && empty[end - 1]) end--;
  return { frames: frames.slice(0, end), rects: rects ? rects.slice(0, end) : rects };
}

function divisors(n, min) {
  const out = [];
  for (let d = min; d <= n; d++) if (n % d === 0) out.push(d);
  return out;
}

/**
 * Guess the frame grid. Strategy: a cut is good if no sprite crosses it (no opaque pixel on
 * both sides of the boundary). Take the smallest cell size whose cuts are all clean.
 */
export function detectGrid(img) {
  const { width: W, height: H, data } = img;
  const op = (x, y) => data[(y * W + x) * 4 + 3] >= ALPHA_CUTOFF;
  let anyTransparent = false;
  for (let i = 3; i < data.length; i += 4) if (data[i] < ALPHA_CUTOFF) { anyTransparent = true; break; }

  const crossX = new Float64Array(W + 1);
  for (let x = 1; x < W; x++) { let c = 0; for (let y = 0; y < H; y++) if (op(x - 1, y) && op(x, y)) c++; crossX[x] = c; }
  const crossY = new Float64Array(H + 1);
  for (let y = 1; y < H; y++) { let c = 0; for (let x = 0; x < W; x++) if (op(x, y - 1) && op(x, y)) c++; crossY[y] = c; }

  // Occupancy of each pixel column / row, to reject cuts that leave a whole row of cells empty.
  const colHas = new Uint8Array(W), rowHas = new Uint8Array(H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (op(x, y)) { colHas[x] = 1; rowHas[y] = 1; }
  const bandEmpty = (has, from, to) => { for (let i = from; i < to; i++) if (has[i]) return false; return true; };

  // axis 'x': only a leading empty column of cells is suspicious (strips often end with empty cells).
  // axis 'y': any empty row of cells means the cut is wrong (sprites sitting low in tall frames).
  const pick = (N, cross, has, axis) => {
    const minCell = Math.min(8, N);
    for (const d of divisors(N, minCell)) {
      if (d === N) return N;
      let bad = 0;
      for (let b = d; b < N; b += d) bad += cross[b];
      if (bad !== 0) continue;
      let emptyBand = false;
      if (axis === 'y') { for (let b = 0; b < N; b += d) if (bandEmpty(has, b, b + d)) { emptyBand = true; break; } }
      else emptyBand = bandEmpty(has, 0, d);
      if (!emptyBand) return d;
    }
    return N;
  };

  let fw, fh, confident = anyTransparent;
  if (anyTransparent) {
    fw = pick(W, crossX, colHas, 'x'); fh = pick(H, crossY, rowHas, 'y');
    // A single strip whose cells came out tall and thin is usually square frames.
    if (fh === H && fw < H && W % H === 0 && fw !== H) {
      let bad = 0; for (let b = H; b < W; b += H) bad += crossX[b];
      if (bad === 0) fw = H;
    }
    if (fw === W && fh < W && H % W === 0) {
      let bad = 0; for (let b = W; b < H; b += W) bad += crossY[b];
      if (bad === 0) fh = W;
    }
  } else {
    if (W > H && W % H === 0) { fw = H; fh = H; }
    else if (H > W && H % W === 0) { fw = W; fh = W; }
    else { fw = W; fh = H; }
  }
  return { frameW: fw, frameH: fh, cols: Math.floor(W / fw), rows: Math.floor(H / fh), confident };
}

export function cornerColor(img) {
  const d = img.data;
  return [d[0], d[1], d[2]];
}

/** Make pixels close to `rgb` transparent (in place). */
export function keyOut(img, rgb, tol = 0) {
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    if (Math.abs(d[i] - rgb[0]) <= tol && Math.abs(d[i + 1] - rgb[1]) <= tol && Math.abs(d[i + 2] - rgb[2]) <= tol) {
      d[i] = d[i + 1] = d[i + 2] = d[i + 3] = 0;
    }
  }
  return img;
}

/** Pack frames (all same size) into a sheet. Returns { raster, rects }. */
export function packSheet(frames, { columns = 0, padding = 0 } = {}) {
  if (!frames.length) return { raster: new Raster(1, 1), rects: [] };
  const fw = frames[0].width, fh = frames[0].height;
  const cols = Math.max(1, Math.min(columns > 0 ? columns : frames.length, frames.length));
  const rows = Math.ceil(frames.length / cols);
  const cw = fw + padding * 2, ch = fh + padding * 2;
  const sheet = new Raster(cols * cw, rows * ch);
  const rects = frames.map((f, i) => {
    const x = (i % cols) * cw + padding, y = Math.floor(i / cols) * ch + padding;
    blit(f, sheet, x, y);
    return { x, y, w: fw, h: fh };
  });
  return { raster: sheet, rects, columns: cols, rows };
}

/** Aseprite-compatible JSON (hash or array). */
export function sheetJson(rects, outFrames, { imageName = 'sheet.png', format = 'hash', sheetW, sheetH, stem = 'frame' } = {}) {
  const entries = rects.map((r, i) => {
    const f = outFrames[i];
    return {
      filename: `${stem} ${i}.png`,
      frame: { x: r.x, y: r.y, w: r.w, h: r.h },
      rotated: false, trimmed: false,
      spriteSourceSize: { x: 0, y: 0, w: r.w, h: r.h },
      sourceSize: { w: r.w, h: r.h },
      duration: Math.round(f.duration),
      smear: { kind: f.kind, sourceFrame: f.source, transition: f.transition ?? null, t: f.t ?? null },
    };
  });
  const frames = format === 'array'
    ? entries
    : Object.fromEntries(entries.map(e => { const { filename, ...rest } = e; return [filename, rest]; }));
  return {
    frames,
    meta: {
      app: 'Sprite Smear', version: '1.0.0', image: imageName, format: 'RGBA8888',
      size: { w: sheetW, h: sheetH }, scale: '1',
      frameTags: [{ name: 'smeared', from: 0, to: Math.max(0, rects.length - 1), direction: 'forward' }],
    },
  };
}
