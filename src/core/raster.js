// Minimal RGBA raster used everywhere (renderer, worker, CLI). No DOM needed.

export class Raster {
  constructor(width, height, data) {
    this.width = width | 0;
    this.height = height | 0;
    this.data = data || new Uint8ClampedArray(this.width * this.height * 4);
  }

  static fromBuffer(width, height, buffer) {
    return new Raster(width, height, new Uint8ClampedArray(buffer));
  }

  clone() {
    return new Raster(this.width, this.height, new Uint8ClampedArray(this.data));
  }

  inside(x, y) {
    return x >= 0 && y >= 0 && x < this.width && y < this.height;
  }

  alphaAt(x, y) {
    if (!this.inside(x, y)) return 0;
    return this.data[(y * this.width + x) * 4 + 3];
  }

  set(x, y, r, g, b, a = 255) {
    if (!this.inside(x, y)) return;
    const i = (y * this.width + x) * 4;
    this.data[i] = r; this.data[i + 1] = g; this.data[i + 2] = b; this.data[i + 3] = a;
  }
}

export const ALPHA_CUTOFF = 128; // pixel-art: alpha >= cutoff counts as opaque

export function opaqueMask(r) {
  const n = r.width * r.height;
  const m = new Uint8Array(n);
  const d = r.data;
  for (let i = 0; i < n; i++) m[i] = d[i * 4 + 3] >= ALPHA_CUTOFF ? 1 : 0;
  return m;
}

export function crop(src, x0, y0, w, h) {
  const out = new Raster(w, h);
  for (let y = 0; y < h; y++) {
    const sy = y0 + y;
    if (sy < 0 || sy >= src.height) continue;
    for (let x = 0; x < w; x++) {
      const sx = x0 + x;
      if (sx < 0 || sx >= src.width) continue;
      const si = (sy * src.width + sx) * 4, di = (y * w + x) * 4;
      out.data[di] = src.data[si]; out.data[di + 1] = src.data[si + 1];
      out.data[di + 2] = src.data[si + 2]; out.data[di + 3] = src.data[si + 3];
    }
  }
  return out;
}

export function pad(src, m) {
  if (!m) return src;
  return crop(src, -m, -m, src.width + 2 * m, src.height + 2 * m);
}

/** Copy src onto dst at (dx,dy). If opaqueOnly, only pixels with alpha >= cutoff are copied. */
export function blit(src, dst, dx, dy, opaqueOnly = false) {
  for (let y = 0; y < src.height; y++) {
    const ty = dy + y;
    if (ty < 0 || ty >= dst.height) continue;
    for (let x = 0; x < src.width; x++) {
      const tx = dx + x;
      if (tx < 0 || tx >= dst.width) continue;
      const si = (y * src.width + x) * 4;
      if (opaqueOnly && src.data[si + 3] < ALPHA_CUTOFF) continue;
      const di = (ty * dst.width + tx) * 4;
      dst.data[di] = src.data[si]; dst.data[di + 1] = src.data[si + 1];
      dst.data[di + 2] = src.data[si + 2]; dst.data[di + 3] = src.data[si + 3];
    }
  }
}

export function bbox(r) {
  let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
  for (let y = 0; y < r.height; y++) {
    for (let x = 0; x < r.width; x++) {
      if (r.data[(y * r.width + x) * 4 + 3] >= ALPHA_CUTOFF) {
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
    }
  }
  return x1 < 0 ? null : { x0, y0, x1, y1 };
}

export function isEmpty(r) {
  const d = r.data;
  for (let i = 3; i < d.length; i += 4) if (d[i] >= ALPHA_CUTOFF) return false;
  return true;
}

export function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return [255, 255, 255];
  const v = parseInt(m[1], 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

export function rgbToHex(r, g, b) {
  return '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('');
}

/** Deterministic PRNG (mulberry32). */
export function rng(seed) {
  let a = (seed >>> 0) || 1;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Stateless hash → [0,1) for (x, y, seed). */
export function hash01(x, y, seed) {
  let h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed | 0, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
