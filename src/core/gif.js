// Self-contained GIF89a decoder (all frames, composited) and encoder (palette-based, transparency, looping).
import { Raster, ALPHA_CUTOFF } from './raster.js';

// ---------------- Decoder ----------------

function lzwDecode(minCodeSize, data, pixelCount) {
  const out = new Uint8Array(pixelCount);
  const clear = 1 << minCodeSize, eoi = clear + 1;
  let codeSize = minCodeSize + 1, codeMask = (1 << codeSize) - 1, next = eoi + 1;
  const prefix = new Int32Array(4096), suffix = new Uint8Array(4096), stack = new Uint8Array(4097);
  for (let i = 0; i < clear; i++) { prefix[i] = -1; suffix[i] = i; }
  let datum = 0, bits = 0, pos = 0, op = 0, old = -1, first = 0;
  while (op < pixelCount) {
    while (bits < codeSize) {
      if (pos >= data.length) return out;
      datum |= data[pos++] << bits;
      bits += 8;
    }
    let code = datum & codeMask;
    datum >>= codeSize; bits -= codeSize;
    if (code === clear) { codeSize = minCodeSize + 1; codeMask = (1 << codeSize) - 1; next = eoi + 1; old = -1; continue; }
    if (code === eoi) break;
    if (old === -1) { out[op++] = suffix[code]; old = code; first = code; continue; }
    const inCode = code;
    let sp = 0;
    if (code >= next) { stack[sp++] = first; code = old; }
    while (code >= clear) { stack[sp++] = suffix[code]; code = prefix[code]; }
    first = suffix[code];
    stack[sp++] = first;
    while (sp > 0 && op < pixelCount) out[op++] = stack[--sp];
    if (next < 4096) {
      prefix[next] = old; suffix[next] = first; next++;
      if ((next & codeMask) === 0 && next < 4096) { codeSize++; codeMask = (1 << codeSize) - 1; }
    }
    old = inCode;
  }
  return out;
}

/** Decode a GIF. Returns { width, height, frames: [{ raster, delay }] } with fully composited frames. */
export function decodeGif(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const sig = String.fromCharCode(...b.subarray(0, 6));
  if (sig !== 'GIF87a' && sig !== 'GIF89a') throw new Error('Not a GIF file');
  let p = 6;
  const W = b[p] | (b[p + 1] << 8), H = b[p + 2] | (b[p + 3] << 8);
  const flags = b[p + 4];
  p += 7;
  let gct = null;
  if (flags & 0x80) {
    const n = 2 << (flags & 7);
    gct = b.subarray(p, p + n * 3); p += n * 3;
  }
  const canvas = new Uint8ClampedArray(W * H * 4);
  const frames = [];
  let gce = { delay: 100, transparent: -1, disposal: 0 };
  let prevCanvas = null;

  while (p < b.length) {
    const block = b[p++];
    if (block === 0x3B) break; // trailer
    if (block === 0x21) {
      const label = b[p++];
      if (label === 0xF9) {
        const size = b[p];
        const pf = b[p + 1];
        const delay = (b[p + 2] | (b[p + 3] << 8)) * 10;
        gce = { delay: delay || 100, transparent: (pf & 1) ? b[p + 4] : -1, disposal: (pf >> 2) & 7 };
        p += size + 1;
        while (b[p] !== 0) p += b[p] + 1;
        p++;
      } else {
        while (p < b.length && b[p] !== 0) p += b[p] + 1;
        p++;
      }
      continue;
    }
    if (block !== 0x2C) break;
    const ix = b[p] | (b[p + 1] << 8), iy = b[p + 2] | (b[p + 3] << 8);
    const iw = b[p + 4] | (b[p + 5] << 8), ih = b[p + 6] | (b[p + 7] << 8);
    const iflags = b[p + 8];
    p += 9;
    let ct = gct;
    if (iflags & 0x80) {
      const n = 2 << (iflags & 7);
      ct = b.subarray(p, p + n * 3); p += n * 3;
    }
    const interlaced = !!(iflags & 0x40);
    const minCode = b[p++];
    const chunks = [];
    let total = 0;
    while (b[p] !== 0) { const n = b[p]; chunks.push(b.subarray(p + 1, p + 1 + n)); total += n; p += n + 1; }
    p++;
    const data = new Uint8Array(total);
    let o = 0; for (const c of chunks) { data.set(c, o); o += c.length; }
    const idx = lzwDecode(minCode, data, iw * ih);

    if (gce.disposal === 3) prevCanvas = new Uint8ClampedArray(canvas);
    const rowOrder = [];
    if (interlaced) {
      for (const [start, step] of [[0, 8], [4, 8], [2, 4], [1, 2]]) for (let y = start; y < ih; y += step) rowOrder.push(y);
    } else for (let y = 0; y < ih; y++) rowOrder.push(y);
    for (let r = 0; r < ih; r++) {
      const y = rowOrder[r] + iy;
      if (y >= H) continue;
      for (let x = 0; x < iw; x++) {
        const cx = x + ix;
        if (cx >= W) continue;
        const ci = idx[r * iw + x];
        if (ci === gce.transparent || !ct || ci * 3 + 2 >= ct.length) continue;
        const di = (y * W + cx) * 4;
        canvas[di] = ct[ci * 3]; canvas[di + 1] = ct[ci * 3 + 1]; canvas[di + 2] = ct[ci * 3 + 2]; canvas[di + 3] = 255;
      }
    }
    frames.push({ raster: new Raster(W, H, new Uint8ClampedArray(canvas)), delay: gce.delay });

    if (gce.disposal === 2) {
      for (let y = iy; y < Math.min(H, iy + ih); y++) for (let x = ix; x < Math.min(W, ix + iw); x++) {
        const di = (y * W + x) * 4;
        canvas[di] = canvas[di + 1] = canvas[di + 2] = canvas[di + 3] = 0;
      }
    } else if (gce.disposal === 3 && prevCanvas) {
      canvas.set(prevCanvas);
    }
    gce = { delay: 100, transparent: -1, disposal: 0 };
  }
  return { width: W, height: H, frames };
}

// ---------------- Encoder ----------------

class ByteWriter {
  constructor() { this.buf = new Uint8Array(1 << 16); this.len = 0; }
  ensure(n) {
    if (this.len + n <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.len + n) size *= 2;
    const nb = new Uint8Array(size); nb.set(this.buf.subarray(0, this.len)); this.buf = nb;
  }
  byte(v) { this.ensure(1); this.buf[this.len++] = v & 255; }
  word(v) { this.byte(v); this.byte(v >> 8); }
  bytes(arr) { this.ensure(arr.length); this.buf.set(arr, this.len); this.len += arr.length; }
  str(s) { for (let i = 0; i < s.length; i++) this.byte(s.charCodeAt(i)); }
  result() { return this.buf.slice(0, this.len); }
}

function lzwEncode(w, indices, minCodeSize) {
  const clear = 1 << minCodeSize, eoi = clear + 1;
  let codeSize = minCodeSize + 1, next = eoi + 1;
  let dict = new Map();
  const sub = [];
  let cur = 0, curBits = 0;
  const emit = code => {
    cur |= code << curBits; curBits += codeSize;
    while (curBits >= 8) { sub.push(cur & 255); cur >>= 8; curBits -= 8; }
  };
  emit(clear);
  let prefix = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i];
    const key = prefix * 4096 + k;
    const found = dict.get(key);
    if (found !== undefined) { prefix = found; continue; }
    emit(prefix);
    if (next < 4096) {
      dict.set(key, next++);
      if (next > (1 << codeSize) && codeSize < 12) codeSize++;
    } else {
      emit(clear);
      dict = new Map(); codeSize = minCodeSize + 1; next = eoi + 1;
    }
    prefix = k;
  }
  emit(prefix);
  emit(eoi);
  if (curBits > 0) sub.push(cur & 255);
  w.byte(minCodeSize);
  for (let i = 0; i < sub.length; i += 255) {
    const n = Math.min(255, sub.length - i);
    w.byte(n);
    for (let j = 0; j < n; j++) w.byte(sub[i + j]);
  }
  w.byte(0);
}

/**
 * Encode frames (Rasters of equal size) as a looping GIF.
 * opts: { delays: ms[], scale: int, background: [r,g,b] | null (null = transparent) }
 */
export function encodeGif(frames, { delays = [], scale = 1, background = null } = {}) {
  const W = frames[0].width * scale, H = frames[0].height * scale;
  // Build a global palette from all frames (≤255 colors + transparent slot).
  const counts = new Map();
  const bgKey = background ? ((background[0] << 16) | (background[1] << 8) | background[2]) : -1;
  if (background) counts.set(bgKey, 1);
  for (const f of frames) {
    const d = f.data;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] < ALPHA_CUTOFF) continue;
      const k = (d[i] << 16) | (d[i + 1] << 8) | d[i + 2];
      counts.set(k, (counts.get(k) || 0) + 1);
    }
  }
  let keys = [...counts.keys()];
  const maxColors = background ? 256 : 255;
  let remap = null;
  if (keys.length > maxColors) {
    // Too many colors: keep the most frequent, map the rest to nearest kept color.
    keys = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, maxColors).map(e => e[0]);
    if (background && !keys.includes(bgKey)) keys[keys.length - 1] = bgKey;
    remap = new Map();
  }
  const index = new Map(keys.map((k, i) => [k, i]));
  const transparentIndex = background ? -1 : keys.length;
  const paletteCount = keys.length + (background ? 0 : 1);
  let bitsPer = 1;
  while ((1 << bitsPer) < paletteCount) bitsPer++;
  const tableSize = 1 << bitsPer;
  const lookup = k => {
    const hit = index.get(k);
    if (hit !== undefined) return hit;
    if (remap.has(k)) return remap.get(k);
    const r = (k >> 16) & 255, g = (k >> 8) & 255, b = k & 255;
    let best = 0, bd = Infinity;
    for (let i = 0; i < keys.length; i++) {
      const kk = keys[i];
      const d = ((kk >> 16 & 255) - r) ** 2 + ((kk >> 8 & 255) - g) ** 2 + ((kk & 255) - b) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
    remap.set(k, best);
    return best;
  };

  const w = new ByteWriter();
  w.str('GIF89a');
  w.word(W); w.word(H);
  w.byte(0x80 | ((bitsPer - 1) << 4) | (bitsPer - 1));
  w.byte(0); w.byte(0);
  for (let i = 0; i < tableSize; i++) {
    if (i < keys.length) { const k = keys[i]; w.byte(k >> 16); w.byte(k >> 8); w.byte(k); }
    else { w.byte(0); w.byte(0); w.byte(0); }
  }
  // Netscape looping extension
  w.byte(0x21); w.byte(0xFF); w.byte(11); w.str('NETSCAPE2.0'); w.byte(3); w.byte(1); w.word(0); w.byte(0);

  const minCode = Math.max(2, bitsPer);
  frames.forEach((f, fi) => {
    const delay = Math.max(2, Math.round((delays[fi] ?? 100) / 10));
    w.byte(0x21); w.byte(0xF9); w.byte(4);
    w.byte((2 << 2) | (transparentIndex >= 0 ? 1 : 0)); // dispose: restore to background
    w.word(delay);
    w.byte(transparentIndex >= 0 ? transparentIndex : 0);
    w.byte(0);
    w.byte(0x2C); w.word(0); w.word(0); w.word(W); w.word(H); w.byte(0);
    const px = new Uint8Array(W * H);
    const d = f.data, fw = f.width;
    for (let y = 0; y < H; y++) {
      const sy = (y / scale) | 0;
      for (let x = 0; x < W; x++) {
        const si = (sy * fw + ((x / scale) | 0)) * 4;
        let v;
        if (d[si + 3] < ALPHA_CUTOFF) v = background ? lookup(bgKey) : transparentIndex;
        else v = lookup((d[si] << 16) | (d[si + 1] << 8) | d[si + 2]);
        px[y * W + x] = v;
      }
    }
    lzwEncode(w, px, minCode);
  });
  w.byte(0x3B);
  return w.result();
}
