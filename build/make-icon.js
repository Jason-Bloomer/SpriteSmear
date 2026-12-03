// Draws the app icon: a red ball with an orange/yellow smear trail on a dark rounded tile (32×32 pixel art, scaled up).
import { writeFileSync } from 'node:fs';
import { Raster, hexToRgb } from '../src/core/raster.js';
import { writePng } from '../cli/png.js';

const N = 32;
const px = new Raster(N, N);
const set = (x, y, hex) => { const c = hexToRgb(hex); px.set(x, y, c[0], c[1], c[2], 255); };
// rounded tile
for (let y = 1; y < 31; y++) for (let x = 1; x < 31; x++) {
  const cx = Math.min(x - 1, 30 - x), cy = Math.min(y - 1, 30 - y);
  if (cx + cy < 3 && !(cx >= 1 && cy >= 1 && cx + cy >= 2)) continue;
  set(x, y, (x + y) % 2 ? '#262534' : '#232231');
}
// smear trail (three tapered bands)
const bands = [['#ffb547', 11, 3], ['#ff7a59', 14, 4], ['#c0392b', 17, 3]];
for (const [col, y0, h] of bands) for (let y = y0; y < y0 + h; y++) {
  const start = 4 + Math.abs(y - (y0 + h / 2 - 0.5)) * 3 + (col === '#ffb547' ? 3 : 0);
  for (let x = Math.round(start); x < 19; x++) if ((x + y) % 3 || x > start + 3) set(x, y, col);
}
// ball
const bx = 21, by = 16, r = 7;
for (let y = -r - 1; y <= r + 1; y++) for (let x = -r - 1; x <= r + 1; x++) {
  const d = Math.hypot(x, y);
  if (d <= r + 0.6) set(bx + x, by + y, '#1b1b2f');
  if (d <= r - 0.4) set(bx + x, by + y, (x + y) / (2 * r) < -0.3 ? '#e8705e' : (x + y) / (2 * r) > 0.3 ? '#7d2121' : '#c0392b');
}
set(18, 12, '#ffffff'); set(19, 12, '#ffffff'); set(18, 13, '#ffffff');

const scale = n => {
  const s = n / N, out = new Raster(n, n);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const i = (((y / s) | 0) * N + ((x / s) | 0)) * 4;
    out.set(x, y, px.data[i], px.data[i + 1], px.data[i + 2], px.data[i + 3]);
  }
  return out;
};
writeFileSync(new URL('./icon.png', import.meta.url), writePng(scale(1024)));
writeFileSync(new URL('../src/icon.png', import.meta.url), writePng(scale(256)));
for (const n of [16, 32, 48, 64, 128, 256]) writeFileSync(new URL(`./icon-${n}.png`, import.meta.url), writePng(scale(n)));
// Windows .ico with PNG-compressed entries (16–256 px)
const sizes = [16, 24, 32, 48, 64, 128, 256];
const pngs = sizes.map(n => writePng(scale(n)));
const head = Buffer.alloc(6 + 16 * sizes.length);
head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4);
let offset = head.length;
sizes.forEach((n, i) => {
  const e = 6 + i * 16;
  head.writeUInt8(n >= 256 ? 0 : n, e); head.writeUInt8(n >= 256 ? 0 : n, e + 1);
  head.writeUInt8(0, e + 2); head.writeUInt8(0, e + 3);
  head.writeUInt16LE(1, e + 4); head.writeUInt16LE(32, e + 6);
  head.writeUInt32LE(pngs[i].length, e + 8); head.writeUInt32LE(offset, e + 12);
  offset += pngs[i].length;
});
writeFileSync(new URL('./icon.ico', import.meta.url), Buffer.concat([head, ...pngs]));
console.log('icons written');
