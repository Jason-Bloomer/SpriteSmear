// Palette extraction, palette files, perceptual nearest-color lookup, shade ramps and dither patterns.
import { ALPHA_CUTOFF, hash01 } from './raster.js';

function srgbToLinear(c) {
  c /= 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function rgbToOklab(r, g, b) {
  const lr = srgbToLinear(r), lg = srgbToLinear(g), lb = srgbToLinear(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
  ];
}

/** A palette with fast nearest-color lookup and darker/lighter shade ramps. */
export class Palette {
  constructor(colors, { metric = 'oklab' } = {}) {
    const seen = new Set();
    this.colors = [];
    for (const c of colors) {
      const key = (c[0] << 16) | (c[1] << 8) | c[2];
      if (seen.has(key)) continue;
      seen.add(key);
      this.colors.push([c[0] | 0, c[1] | 0, c[2] | 0]);
    }
    if (!this.colors.length) this.colors.push([0, 0, 0], [255, 255, 255]);
    this.metric = metric;
    this.lab = this.colors.map(c => rgbToOklab(c[0], c[1], c[2]));
    this.cache = new Map();
    this._buildRamps();
  }

  get size() { return this.colors.length; }

  _dist(i, L, A, B, r, g, b) {
    if (this.metric === 'rgb') {
      const c = this.colors[i];
      const dr = c[0] - r, dg = c[1] - g, db = c[2] - b;
      // "redmean" weighting: cheap and better than plain Euclidean RGB
      const rm = (c[0] + r) / 2;
      return (2 + rm / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rm) / 256) * db * db;
    }
    const l = this.lab[i];
    const dL = l[0] - L, dA = l[1] - A, dB = l[2] - B;
    return dL * dL + dA * dA + dB * dB;
  }

  /** Index of the nearest palette color. */
  nearest(r, g, b) {
    const key = (r << 16) | (g << 8) | b;
    const hit = this.cache.get(key);
    if (hit !== undefined) return hit;
    const [L, A, B] = this.metric === 'rgb' ? [0, 0, 0] : rgbToOklab(r, g, b);
    let best = 0, bestD = Infinity;
    for (let i = 0; i < this.colors.length; i++) {
      const d = this._dist(i, L, A, B, r, g, b);
      if (d < bestD) { bestD = d; best = i; }
    }
    if (this.cache.size > 200000) this.cache.clear();
    this.cache.set(key, best);
    return best;
  }

  snap(r, g, b) { return this.colors[this.nearest(r, g, b)]; }

  // For every color, the best "one shade darker" and "one shade lighter" neighbour:
  // lightness moves by about one step while hue and chroma stay as close as possible.
  _buildRamps() {
    const n = this.colors.length;
    this.darker = new Int32Array(n);
    this.lighter = new Int32Array(n);
    const TARGET = 0.1, MIN_STEP = 0.015, CHROMA_W = 3;
    for (let i = 0; i < n; i++) {
      const [L, A, B] = this.lab[i];
      let bd = i, bdS = Infinity, bl = i, blS = Infinity;
      for (let j = 0; j < n; j++) {
        if (j === i) continue;
        const [L2, A2, B2] = this.lab[j];
        const dL = L - L2;
        const chroma = (A - A2) ** 2 + (B - B2) ** 2;
        if (dL > MIN_STEP) {
          const s = (dL - TARGET) ** 2 + chroma * CHROMA_W;
          if (s < bdS) { bdS = s; bd = j; }
        } else if (-dL > MIN_STEP) {
          const s = (-dL - TARGET) ** 2 + chroma * CHROMA_W;
          if (s < blS) { blS = s; bl = j; }
        }
      }
      this.darker[i] = bd;
      this.lighter[i] = bl;
    }
    let dk = 0, lt = 0;
    for (let i = 1; i < n; i++) {
      if (this.lab[i][0] < this.lab[dk][0]) dk = i;
      if (this.lab[i][0] > this.lab[lt][0]) lt = i;
    }
    this.darkestIndex = dk;
    this.lightestIndex = lt;
  }

  /** Step through the shade ramp: steps > 0 darker, < 0 lighter. */
  shade(index, steps) {
    let i = index;
    if (steps > 0) for (let k = 0; k < steps; k++) i = this.darker[i];
    else for (let k = 0; k < -steps; k++) i = this.lighter[i];
    return i;
  }
}

/** Unique opaque colors of the given rasters; reduced by median cut if more than maxColors. */
export function extractPalette(rasters, maxColors = 256) {
  const counts = new Map();
  for (const r of rasters) {
    const d = r.data;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] < ALPHA_CUTOFF) continue;
      const key = (d[i] << 16) | (d[i + 1] << 8) | d[i + 2];
      counts.set(key, (counts.get(key) || 0) + 1);
    }
  }
  let colors = [...counts.entries()].map(([k, c]) => ({ rgb: [(k >> 16) & 255, (k >> 8) & 255, k & 255], count: c }));
  if (colors.length > maxColors) colors = medianCut(colors, maxColors);
  else colors = colors.map(c => c.rgb);
  colors.sort((a, b) => rgbToOklab(...a)[0] - rgbToOklab(...b)[0]);
  return colors;
}

function medianCut(colors, k) {
  let boxes = [colors];
  while (boxes.length < k) {
    let bi = -1, bestRange = -1, bestCh = 0;
    boxes.forEach((box, i) => {
      if (box.length < 2) return;
      for (let ch = 0; ch < 3; ch++) {
        let lo = 255, hi = 0;
        for (const c of box) { if (c.rgb[ch] < lo) lo = c.rgb[ch]; if (c.rgb[ch] > hi) hi = c.rgb[ch]; }
        if (hi - lo > bestRange) { bestRange = hi - lo; bi = i; bestCh = ch; }
      }
    });
    if (bi < 0 || bestRange <= 0) break;
    const box = boxes[bi].slice().sort((a, b) => a.rgb[bestCh] - b.rgb[bestCh]);
    const total = box.reduce((s, c) => s + c.count, 0);
    let acc = 0, cut = 1;
    for (let i = 0; i < box.length - 1; i++) { acc += box[i].count; if (acc >= total / 2) { cut = i + 1; break; } }
    boxes.splice(bi, 1, box.slice(0, cut), box.slice(cut));
  }
  return boxes.map(box => {
    let r = 0, g = 0, b = 0, n = 0;
    for (const c of box) { r += c.rgb[0] * c.count; g += c.rgb[1] * c.count; b += c.rgb[2] * c.count; n += c.count; }
    return [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
  });
}

/**
 * Parse a palette file's text: GIMP .gpl, JASC .pal, Paint.NET .txt, .hex, or anything containing hex codes.
 * Returns [[r,g,b], ...]. Image palettes (.png) are handled by the caller via paletteFromImage.
 */
export function parsePaletteText(text) {
  const lines = text.replace(/\r/g, '').split('\n');
  const first = (lines[0] || '').trim();
  const out = [];
  if (/^GIMP Palette/i.test(first)) {
    for (const line of lines.slice(1)) {
      const m = /^\s*(\d{1,3})\s+(\d{1,3})\s+(\d{1,3})/.exec(line);
      if (m) out.push([+m[1], +m[2], +m[3]]);
    }
    return out;
  }
  if (/^JASC-PAL/i.test(first)) {
    for (const line of lines.slice(3)) {
      const m = /^\s*(\d{1,3})\s+(\d{1,3})\s+(\d{1,3})/.exec(line);
      if (m) out.push([+m[1], +m[2], +m[3]]);
    }
    return out;
  }
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith(';') || line.startsWith('//')) continue;
    const re = /#?\b([0-9a-f]{8}|[0-9a-f]{6})\b/gi;
    let m;
    while ((m = re.exec(line))) {
      const hex = m[1].length === 8 ? m[1].slice(2) : m[1]; // Paint.NET is AARRGGBB
      const v = parseInt(hex, 16);
      out.push([(v >> 16) & 255, (v >> 8) & 255, v & 255]);
    }
  }
  return out;
}

export function paletteFromImage(raster, max = 256) {
  const out = [], seen = new Set(), d = raster.data;
  for (let i = 0; i < d.length && out.length < max; i += 4) {
    if (d[i + 3] < ALPHA_CUTOFF) continue;
    const key = (d[i] << 16) | (d[i + 1] << 8) | d[i + 2];
    if (seen.has(key)) continue;
    seen.add(key);
    out.push([d[i], d[i + 1], d[i + 2]]);
  }
  return out;
}

export function paletteToGpl(colors, name = 'Sprite Smear') {
  return ['GIMP Palette', `Name: ${name}`, 'Columns: 8', '#',
    ...colors.map(c => `${String(c[0]).padStart(3)} ${String(c[1]).padStart(3)} ${String(c[2]).padStart(3)}\tUntitled`)].join('\n') + '\n';
}

// ---- Dithering ----
const BAYER2 = [0, 2, 3, 1];
const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
// Recursive construction: B(2n)[y][x] = 4·B(n)[y mod n][x mod n] + B2[⌊y/n⌋][⌊x/n⌋]
const BAYER8 = (() => {
  const m = new Array(64);
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
    m[y * 8 + x] = 4 * BAYER4[(y & 3) * 4 + (x & 3)] + BAYER2[(y >> 2) * 2 + (x >> 2)];
  }
  return m;
})();

/** Threshold in (0,1) for pixel (x,y). A pixel with coverage `a` is drawn when a > threshold. */
export function ditherThreshold(pattern, x, y, seed = 0) {
  switch (pattern) {
    case 'bayer2': return (BAYER2[(y & 1) * 2 + (x & 1)] + 0.5) / 4;
    case 'bayer8': return (BAYER8[(y & 7) * 8 + (x & 7)] + 0.5) / 64;
    case 'checker': return ((x + y) & 1) ? 0.75 : 0.25;
    case 'noise': return hash01(x, y, seed);
    case 'bayer4':
    default: return (BAYER4[(y & 3) * 4 + (x & 3)] + 0.5) / 16;
  }
}
