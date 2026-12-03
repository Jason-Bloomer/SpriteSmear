#!/usr/bin/env node
// Generates small sample animations to try the tool on: a bouncing ball, a sword swing and a dash.
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Raster, hexToRgb } from '../src/core/raster.js';
import { packSheet } from '../src/core/sheet.js';
import { encodeGif } from '../src/core/gif.js';
import { writePng } from '../cli/png.js';

const here = dirname(fileURLToPath(import.meta.url));
const OUT = join(here, 'samples');
mkdirSync(OUT, { recursive: true });

const C = Object.fromEntries(Object.entries({
  ink: '#1b1b2f', shadow: '#3b2f5c', red: '#c0392b', redLight: '#e8705e', redDark: '#7d2121',
  skin: '#f2c39b', skinDark: '#c98b6b', blue: '#3e6fb0', blueDark: '#27406e', steel: '#d9e3ea',
  steelDark: '#8a9aa8', gold: '#e8b33a', green: '#4fa35a', greenDark: '#2d6a3a', white: '#ffffff',
}).map(([k, v]) => [k, hexToRgb(v)]));

function px(r, x, y, c) { r.set(Math.round(x), Math.round(y), c[0], c[1], c[2], 255); }
function rect(r, x, y, w, h, c) { for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) px(r, x + i, y + j, c); }
function disc(r, cx, cy, rad, c) {
  for (let y = Math.floor(cy - rad); y <= Math.ceil(cy + rad); y++)
    for (let x = Math.floor(cx - rad); x <= Math.ceil(cx + rad); x++)
      if ((x - cx) ** 2 + (y - cy) ** 2 <= rad * rad) px(r, x, y, c);
}
function line(r, x0, y0, x1, y1, c, thick = 1) {
  const n = Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 2) + 1;
  for (let k = 0; k <= n; k++) {
    const x = x0 + (x1 - x0) * k / n, y = y0 + (y1 - y0) * k / n;
    if (thick === 1) px(r, x, y, c); else disc(r, x, y, (thick - 1) / 2, c);
  }
}

// ---- 1. Bouncing ball: slow at the top, fast near the ground ----
function ball() {
  const ys = [6, 7, 10, 15, 23, 34, 34, 23, 15, 10, 7];
  return ys.map((y, i) => {
    const r = new Raster(32, 48);
    const squash = i === 5 || i === 6;
    const rx = squash ? 8 : 6, ry = squash ? 4.5 : 6;
    for (let yy = -ry - 1; yy <= ry + 1; yy++) for (let xx = -rx - 1; xx <= rx + 1; xx++) {
      const d = (xx / (rx + 0.6)) ** 2 + (yy / (ry + 0.6)) ** 2;
      if (d <= 1) px(r, 16 + xx, y + 6 + yy, C.ink);
    }
    for (let yy = -ry; yy <= ry; yy++) for (let xx = -rx; xx <= rx; xx++) {
      const d = (xx / rx) ** 2 + (yy / ry) ** 2;
      if (d <= 1) {
        const lit = (xx + yy) / (rx + ry);
        px(r, 16 + xx, y + 6 + yy, lit < -0.35 ? C.redLight : lit > 0.3 ? C.redDark : C.red);
      }
    }
    px(r, 13, y + 3, C.white);
    return r;
  });
}

// ---- 2. Sword swing: the arm and sword rotate fast between windup and strike ----
function swing() {
  const angles = [75, -95, -110, 25, 55, 70];
  return angles.map(deg => {
    const r = new Raster(48, 48);
    rect(r, 15, 34, 3, 9, C.blueDark); rect(r, 20, 34, 3, 9, C.blueDark); // legs
    rect(r, 14, 22, 10, 13, C.blue); rect(r, 14, 22, 1, 13, C.blueDark);   // body
    disc(r, 19, 16, 5, C.ink); disc(r, 19, 16, 4, C.skin);                // head
    px(r, 21, 15, C.ink); rect(r, 15, 18, 2, 2, C.skinDark);
    const a = deg * Math.PI / 180;
    const sx = 23, sy = 24;                                                 // shoulder
    const hx = sx + Math.cos(a) * 6, hy = sy + Math.sin(a) * 6;            // hand
    line(r, sx, sy, hx, hy, C.skinDark, 2);
    const tx = hx + Math.cos(a) * 17, ty = hy + Math.sin(a) * 17;          // blade tip
    line(r, hx, hy, tx, ty, C.steelDark, 2);
    line(r, hx + Math.cos(a), hy + Math.sin(a), tx, ty, C.steel, 1);
    const gx = Math.cos(a + Math.PI / 2) * 3, gy = Math.sin(a + Math.PI / 2) * 3;
    line(r, hx - gx, hy - gy, hx + gx, hy + gy, C.gold, 1);               // guard
    return r;
  });
}

// ---- 3. Dash: a slime that winds up, then zips across the frame ----
function dash() {
  const xs = [10, 10, 9, 30, 50, 54, 54];
  return xs.map((x, i) => {
    const r = new Raster(72, 32);
    const crouch = i === 1 || i === 2;
    const w = crouch ? 9 : 7, h = crouch ? 5 : 7, base = 26;
    for (let yy = -h - 1; yy <= 0; yy++) for (let xx = -w - 1; xx <= w + 1; xx++) {
      const d = (xx / (w + 0.8)) ** 2 + ((yy) / (h + 0.8)) ** 2;
      if (d <= 1) px(r, x + xx, base + yy, C.greenDark);
    }
    for (let yy = -h; yy <= 0; yy++) for (let xx = -w; xx <= w; xx++) {
      const d = (xx / w) ** 2 + (yy / h) ** 2;
      if (d <= 1) px(r, x + xx, base + yy, yy < -h * 0.5 && xx < 0 ? C.white : C.green);
    }
    rect(r, x + 1, base - h + 2, 1, 2, C.ink); rect(r, x + 4, base - h + 2, 1, 2, C.ink);
    return r;
  });
}

const sets = { ball: ball(), swing: swing(), dash: dash() };
for (const [name, frames] of Object.entries(sets)) {
  const { raster } = packSheet(frames, { columns: frames.length });
  writeFileSync(join(OUT, `${name}-sheet.png`), writePng(raster));
  console.log(`${name}-sheet.png  ${frames.length} frames of ${frames[0].width}x${frames[0].height}`);
}
writeFileSync(join(OUT, 'swing.gif'), encodeGif(sets.swing, { delays: [300, 150, 120, 80, 100, 250], scale: 1 }));
console.log('swing.gif        6 frames with per-frame delays');
