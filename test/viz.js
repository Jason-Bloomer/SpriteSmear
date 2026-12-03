// Montage for eyeballing results: top row = source frames, bottom row = output (generated frames outlined).
import { Raster, blit } from '../src/core/raster.js';
export function montage(src, result, scale = 4) {
  const fw = result.frames[0].raster.width, fh = result.frames[0].raster.height;
  const cols = Math.max(src.length, result.frames.length);
  const cw = fw * scale + 6, ch = fh * scale + 6;
  const out = new Raster(cols * cw, ch * 2 + 4);
  for (let i = 0; i < out.data.length; i += 4) { out.data[i] = 40; out.data[i + 1] = 38; out.data[i + 2] = 52; out.data[i + 3] = 255; }
  const put = (r, cx, cy, border) => {
    for (let y = -2; y < fh * scale + 2; y++) for (let x = -2; x < fw * scale + 2; x++) {
      const X = cx + 3 + x, Y = cy + 3 + y;
      const inside = x >= 0 && y >= 0 && x < fw * scale && y < fh * scale;
      if (!inside) { if (border) out.set(X, Y, ...border); continue; }
      const sx = (x / scale) | 0, sy = (y / scale) | 0;
      const m = r.margin || 0;
      const i = (sy * r.width + sx) * 4;
      if (sx < r.width && sy < r.height && r.data[i + 3] > 127) out.set(X, Y, r.data[i], r.data[i + 1], r.data[i + 2]);
      else { const c = ((x >> 3) + (y >> 3)) & 1 ? 70 : 60; out.set(X, Y, c, c, c + 8); }
    }
  };
  const m = result.margin || 0;
  src.forEach((f, i) => { const p = new Raster(fw, fh); blit(f, p, m, m); put(p, i * cw, 0, null); });
  result.frames.forEach((f, i) => put(f.raster, i * cw, ch + 4, f.kind === 'inbetween' ? [255, 200, 40] : f.kind === 'painted' ? [80, 200, 255] : null));
  return out;
}
