// Effect renderers. All drawing goes through Layer.plot, which applies palette lock and dithered coverage,
// so every generated pixel is a solid palette color (no semi-transparent pixels, no new colors).
import { Raster, ALPHA_CUTOFF, hexToRgb, hash01, blit } from './raster.js';
import { ditherThreshold } from './palette.js';

export class Layer {
  constructor(w, h, ctx) {
    this.r = new Raster(w, h);
    this.ctx = ctx;
  }
  /** Plot pixel (x,y) with color rgb at `coverage` (0..1, dithered). */
  plot(x, y, rgb, coverage = 1) {
    x = Math.round(x); y = Math.round(y);
    const r = this.r;
    if (x < 0 || y < 0 || x >= r.width || y >= r.height) return;
    if (coverage < 1) {
      if (coverage <= 0) return;
      if (coverage <= ditherThreshold(this.ctx.dither, x, y, this.ctx.seed)) return;
    }
    let c = rgb;
    if (this.ctx.lock) c = this.ctx.pal.snap(rgb[0], rgb[1], rgb[2]);
    const i = (y * r.width + x) * 4;
    r.data[i] = c[0]; r.data[i + 1] = c[1]; r.data[i + 2] = c[2]; r.data[i + 3] = 255;
  }
}

/**
 * Position of pixel p a fraction `s` of the way back toward where it was in the previous frame
 * (s = 0: where it is now, s = 1: where it came from, s > 1: further back, s < 0: ahead).
 * Straight line, or an arc around the pivot when the move was fitted as a rotation.
 */
export function makePath(an) {
  if (an.rotation) {
    const { cx, cy, theta } = an.rotation;
    return (p, s) => {
      const a = -s * theta, c = Math.cos(a), sn = Math.sin(a);
      const x = p.x - cx, y = p.y - cy;
      return [cx + x * c - y * sn, cy + x * sn + y * c];
    };
  }
  return (p, s) => [p.x - s * p.dx, p.y - s * p.dy];
}
const straight = (p, s) => [p.x - s * p.dx, p.y - s * p.dy];

/** Collect the moving pixels of B with their vectors and coordinates along / across the motion. */
export function movingPixels(B, an) {
  const w = B.width, d = B.data, P = [];
  const dir = an.dir;
  let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
  for (let i = 0; i < an.moving.length; i++) {
    if (!an.moving[i]) continue;
    const x = i % w, y = (i / w) | 0;
    const u = dir.x * x + dir.y * y, v = -dir.y * x + dir.x * y;
    if (u < uMin) uMin = u; if (u > uMax) uMax = u;
    if (v < vMin) vMin = v; if (v > vMax) vMax = v;
    P.push({ i, x, y, dx: an.fx[i], dy: an.fy[i], r: d[i * 4], g: d[i * 4 + 1], b: d[i * 4 + 2], u, v });
  }
  const uSpan = Math.max(1, uMax - uMin), vMid = (vMin + vMax) / 2, vHalf = Math.max(0.5, (vMax - vMin) / 2);
  P.extent = uSpan;
  const rot = an.rotation;
  let rMin = Infinity, rMax = -Infinity;
  if (rot) for (const p of P) { p.r0 = Math.hypot(p.x - rot.cx, p.y - rot.cy); rMin = Math.min(rMin, p.r0); rMax = Math.max(rMax, p.r0); }
  for (const p of P) {
    p.vpx = Math.round(p.v);
    p.u = (p.u - uMin) / uSpan;     // 0 = trailing edge, 1 = leading edge
    p.v = (p.v - vMid) / vHalf;     // -1..1 across the motion
    if (rot) {
      // Arcs: taper from the inside of the swing, so the outer edge stays sharp (crescent "slash" shape)
      p.mag = Math.abs(rot.theta) * p.r0;
      p.v = rMax > rMin ? (rMax - p.r0) / (rMax - rMin) : 0;
      p.vpx = Math.round(p.r0);
    } else p.mag = Math.hypot(p.dx, p.dy);
  }
  return P;
}

function coverageFor(f, fade) {
  if (fade <= 0 || f <= 1 - fade) return 1;
  return Math.max(0, (1 - f) / fade);
}

function makeColorFn(mode, ctx, P, steps, custom) {
  const pal = ctx.pal;
  if (mode === 'flat') {
    let r = 0, g = 0, b = 0;
    for (const p of P) { r += p.r; g += p.g; b += p.b; }
    const n = Math.max(1, P.length);
    const avg = pal.snap(Math.round(r / n), Math.round(g / n), Math.round(b / n));
    return () => avg;
  }
  if (mode === 'custom') { const c = hexToRgb(custom); return () => c; }
  if (mode === 'darken' || mode === 'lighten') {
    const sign = mode === 'darken' ? 1 : -1;
    return (p, f) => {
      if (p.pi === undefined) p.pi = pal.nearest(p.r, p.g, p.b);
      const k = Math.round(f * steps);
      return k === 0 ? [p.r, p.g, p.b] : pal.colors[pal.shade(p.pi, sign * k)];
    };
  }
  return p => [p.r, p.g, p.b];
}

/**
 * geo: { hFrac, sb, sa } — head offset as a fraction of the motion vector, and trail spans behind/ahead.
 */
export function drawSmear(layer, P, ctx, geo) {
  const s = ctx.s.smear;
  const L = s.length * ctx.intensity * ctx.strength;
  if (L <= 0 || !P.length) return;
  const wantBehind = s.direction !== 'ahead', wantAhead = s.direction !== 'behind';
  let sb = wantBehind ? geo.sb : 0, sa = wantAhead ? geo.sa : 0;
  if (sb + sa === 0) { sb = geo.sb; sa = geo.sa; }
  const elong = s.elongation, taper = s.taper, fade = s.fade, jitter = s.jitter;
  const color = makeColorFn(s.color, ctx, P, s.colorSteps, s.customColor);
  const seed = ctx.seed + ctx.transition * 7919;

  // f = how far along the visible trail a point is (0 at the sprite's trailing edge, 1 at the full trail length),
  // used for taper, fade and shading. `inner` = part of the segment (px) that lies inside the sprite itself.
  const path = makePath(ctx.an);
  const rot = ctx.an.rotation;
  const gapOffset = rot
    ? (p, x, y) => { const dx = x - rot.cx, dy = y - rot.cy, r = Math.hypot(dx, dy) || 1; return [0.5 * dx / r, 0.5 * dy / r]; }
    : p => { const m = Math.hypot(p.dx, p.dy) || 1; return [-0.5 * p.dy / m, 0.5 * p.dx / m]; };
  const trail = (p, s0, sLen, span, inner) => {
    const len = Math.abs(sLen) * p.mag;
    const steps = Math.max(1, Math.ceil(len * 1.5));
    const full = L * span * p.mag;
    for (let k = 0; k <= steps; k++) {
      const t = k / steps;
      const f = full > 0 ? Math.max(0, t * len - inner) / full : 0;
      if (f > 0 && Math.abs(p.v) > 1 - taper * f + 1e-6) continue;
      const [x, y] = path(p, s0 + sLen * t);
      const c = color(p, f), cov = coverageFor(f, fade);
      layer.plot(x, y, c, cov);
      // Neighbouring trails drift apart on arcs and diagonals; a second sample half a pixel outward closes the gaps.
      const [ox, oy] = gapOffset(p, x, y);
      layer.plot(x + ox, y + oy, c, cov);
    }
  };

  // When the pose is drawn on top of the trail ("covered"), the stretched copy must fit entirely in the
  // trail region behind it, otherwise only its trailing colors would show. Pixel at u (0 = trailing edge)
  // gets a segment of length (1-u)·D + u·E, so the whole shape's color bands are compressed into the trail.
  // Uncovered (no pose on top), (1-u)·D stretches the shape uniformly from its old to its new position.
  const covered = geo.covered && s.layer !== 'front';
  const E = P.extent || 1;
  const order = P.slice().sort((p, q) => p.u - q.u); // trailing first, leading pixels end on top
  for (const p of order) {
    const rowJ = 1 - jitter * hash01(p.vpx, 17, seed);
    if (sb > 0) {
      const D = p.mag * L * sb;
      const stretch = covered && D > 0 ? (1 - p.u) + p.u * E / D : 1 - p.u;
      const lag = (1 - elong) + elong * stretch;
      trail(p, geo.hFrac, L * sb * lag * rowJ, sb, p.u * E * elong);
    }
    if (sa > 0) {
      const lag = (1 - elong) + elong * p.u;
      trail(p, geo.hFrac, -L * sa * lag * rowJ, sa, (1 - p.u) * E * elong);
    }
    if (sb <= 0 && sa <= 0) { const [x, y] = path(p, geo.hFrac); layer.plot(x, y, color(p, 0), 1); }
  }
}

export function drawMultiples(layer, P, ctx, geo, B, an) {
  const s = ctx.s.multiples;
  const N = s.count, S = s.spread * ctx.intensity * ctx.strength;
  let set = P;
  if (s.scope === 'whole') {
    const w = B.width, d = B.data;
    const mx = an.mean.x || an.dir.x * an.score, my = an.mean.y || an.dir.y * an.score;
    set = [];
    for (let i = 0; i < w * B.height; i++) {
      if (d[i * 4 + 3] < ALPHA_CUTOFF) continue;
      set.push({ i, x: i % w, y: (i / w) | 0, dx: mx, dy: my, r: d[i * 4], g: d[i * 4 + 1], b: d[i * 4 + 2] });
    }
  }
  if (!set.length) return;
  const inSet = new Set(set.map(p => p.i));
  const w = B.width;
  const isEdge = p => !inSet.has(p.i - 1) || !inSet.has(p.i + 1) || !inSet.has(p.i - w) || !inSet.has(p.i + w) || p.x === 0 || p.x === w - 1;
  const span = geo.sb > 0 ? geo.sb : -geo.sa; // copies trail behind; on a "previous pose" in-between they lead ahead
  const solid = hexToRgb(s.color);
  const path = s.scope === 'whole' ? straight : makePath(an);
  for (let k = N; k >= 1; k--) {
    const off = geo.hFrac + span * S * (k / N);
    const cov = 1 - s.fade * (k / N) * 0.9;
    for (const p of set) {
      if (s.style === 'outline' && !isEdge(p)) continue;
      let c;
      if (s.style === 'full') {
        if (p.pi === undefined) p.pi = ctx.pal.nearest(p.r, p.g, p.b);
        c = s.darken ? ctx.pal.colors[ctx.pal.shade(p.pi, s.darken * k)] : [p.r, p.g, p.b];
      } else c = solid;
      const [x, y] = path(p, off);
      layer.plot(x, y, c, cov);
    }
  }
}

export function drawLines(layer, P, ctx, geo, an) {
  const s = ctx.s.lines;
  if (!P.length || geo.sb <= 0) return;
  const w = an.width;
  const seed = ctx.seed + ctx.transition * 104729;
  const mean = Math.hypot(an.mean.x, an.mean.y) > 0.01 ? an.mean : { x: an.dir.x * an.score, y: an.dir.y * an.score };
  // Trailing-edge pixels: the pixel one step behind is not part of the moving set.
  const buckets = new Map();
  for (const p of P) {
    const v = s.follow === 'local' ? { x: p.dx, y: p.dy } : mean;
    const m = Math.hypot(v.x, v.y);
    if (m < 0.01) continue;
    const bx = Math.round(p.x - v.x / m), by = Math.round(p.y - v.y / m);
    if (bx >= 0 && by >= 0 && bx < w && by < an.height && an.moving[by * w + bx]) continue;
    const key = Math.floor(p.vpx / s.spacing);
    const cur = buckets.get(key);
    if (!cur || p.u < cur.u) buckets.set(key, p);
  }
  const keys = [...buckets.keys()].sort((a, b) => a - b);
  if (!keys.length) return;
  let chosen;
  if (keys.length <= s.count) chosen = keys;
  else if (s.count === 1) chosen = [keys[keys.length >> 1]];
  else {
    chosen = [];
    for (let i = 0; i < s.count; i++) chosen.push(keys[Math.round(i * (keys.length - 1) / (s.count - 1))]);
  }
  const fixed = s.color === 'custom' ? hexToRgb(s.customColor)
    : s.color === 'darkest' ? ctx.pal.colors[ctx.pal.darkestIndex]
      : s.color === 'lightest' ? ctx.pal.colors[ctx.pal.lightestIndex] : null;

  const path = s.follow === 'local' ? makePath(an) : straight;
  chosen.forEach((key, idx) => {
    const p0 = buckets.get(key);
    const p = s.follow === 'local' ? p0 : { ...p0, dx: mean.x, dy: mean.y };
    const mag = s.follow === 'local' ? p0.mag : Math.hypot(mean.x, mean.y);
    if (!(mag > 0.01)) return;
    const r1 = hash01(idx, key, seed), r2 = hash01(key, idx + 31, seed);
    const len = Math.max(s.minLength, s.length * ctx.intensity * ctx.strength * mag * geo.sb) * (1 - s.jitter * 0.6 * r1);
    const gap = s.gap + Math.round(s.jitter * 2 * r2);
    const c = fixed || [p.r, p.g, p.b];
    const steps = Math.max(1, Math.ceil(len * 1.5));
    for (let k = 0; k <= steps; k++) {
      const t = k / steps;
      const sAt = geo.hFrac + (gap + 1 + t * len) / mag;
      const [x, y] = path(p, sAt);
      const [x2, y2] = path(p, sAt + 0.5 / mag);
      const tl = Math.hypot(x2 - x, y2 - y) || 1;
      const nx = -(y2 - y) / tl, ny = (x2 - x) / tl;
      for (let th = 0; th < s.thickness; th++) {
        const o = th - Math.floor((s.thickness - 1) / 2);
        layer.plot(x + nx * o, y + ny * o, c, coverageFor(t, s.fade));
      }
    }
  });
}

export function drawGhosts(layer, ctx, frames, bIndex, B) {
  const s = ctx.s.ghosts;
  const n = frames.length, w = B.width, bd = B.data;
  const tint = hexToRgb(s.color);
  for (let k = s.count; k >= 1; k--) {
    let fi = bIndex - k;
    if (fi < 0) { if (!ctx.loop) continue; fi = ((fi % n) + n) % n; }
    if (fi === bIndex) continue;
    const G = frames[fi], gd = G.data;
    const cov = 1 - s.fade * (k / (s.count + 0.5));
    for (let i = 0; i < w * B.height; i++) {
      const j = i * 4;
      if (gd[j + 3] < ALPHA_CUTOFF) continue;
      if (s.scope === 'moving' && bd[j + 3] >= ALPHA_CUTOFF && bd[j] === gd[j] && bd[j + 1] === gd[j + 1] && bd[j + 2] === gd[j + 2]) continue;
      let c;
      if (s.style === 'full') {
        const pi = ctx.pal.nearest(gd[j], gd[j + 1], gd[j + 2]);
        c = s.darken ? ctx.pal.colors[ctx.pal.shade(pi, s.darken * k)] : [gd[j], gd[j + 1], gd[j + 2]];
      } else if (s.style === 'tint') {
        const a = s.tintAmount;
        c = [gd[j] + (tint[0] - gd[j]) * a, gd[j + 1] + (tint[1] - gd[j + 1]) * a, gd[j + 2] + (tint[2] - gd[j + 2]) * a].map(Math.round);
      } else c = tint;
      layer.plot(i % w, (i / w) | 0, c, cov);
    }
  }
}

/** Base pose for an in-between frame. */
export function basePose(A, B, an, mode, hFrac) {
  if (mode === 'previous') return A.clone();
  if (mode === 'next') return B.clone();
  const out = new Raster(B.width, B.height);
  const w = B.width, d = B.data;
  for (let i = 0; i < an.moving.length; i++) {
    if (d[i * 4 + 3] < ALPHA_CUTOFF || an.moving[i]) continue;
    out.data.set(d.subarray(i * 4, i * 4 + 4), i * 4);
  }
  if (mode === 'interpolate') {
    const path = makePath(an);
    for (let i = 0; i < an.moving.length; i++) {
      if (!an.moving[i]) continue;
      const [px, py] = path({ x: i % w, y: (i / w) | 0, dx: an.fx[i], dy: an.fy[i] }, hFrac);
      const x = Math.round(px), y = Math.round(py);
      if (x < 0 || y < 0 || x >= w || y >= B.height) continue;
      out.data.set(d.subarray(i * 4, i * 4 + 4), (y * w + x) * 4);
    }
  }
  return out;
}

export function compose(back, base, front) {
  const out = back.clone();
  blit(base, out, 0, 0, true);
  if (front) blit(front, out, 0, 0, true);
  return out;
}
