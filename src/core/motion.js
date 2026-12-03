// Motion analysis between two frames: per-pixel motion vectors for the pixels of the *later* frame,
// plus summary numbers (speed, direction, thickness) used to decide whether a move is "fast".
import { ALPHA_CUTOFF } from './raster.js';

function masks(A, B, tol) {
  const n = B.width * B.height, a = A.data, b = B.data;
  const opA = new Uint8Array(n), opB = new Uint8Array(n);
  const chB = new Uint8Array(n), chA = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const j = i * 4;
    const oa = a[j + 3] >= ALPHA_CUTOFF, ob = b[j + 3] >= ALPHA_CUTOFF;
    opA[i] = oa; opB[i] = ob;
    let same;
    if (!oa && !ob) same = true;
    else if (oa !== ob) same = false;
    else same = Math.abs(a[j] - b[j]) <= tol && Math.abs(a[j + 1] - b[j + 1]) <= tol && Math.abs(a[j + 2] - b[j + 2]) <= tol;
    if (!same) { if (ob) chB[i] = 1; if (oa) chA[i] = 1; }
  }
  return { opA, opB, chB, chA };
}

function centroid(mask, w, h) {
  let sx = 0, sy = 0, n = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (mask[y * w + x]) { sx += x; sy += y; n++; }
  return n ? { x: sx / n, y: sy / n, n } : null;
}

/** Fraction of opaque pixels that match when A is shifted by (ox, oy) onto B. */
function shiftQuality(A, B, m, ox, oy) {
  const w = B.width, h = B.height, a = A.data, b = B.data;
  let good = 0, total = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const sx = x - ox, sy = y - oy;
      const inA = sx >= 0 && sy >= 0 && sx < w && sy < h;
      const ai = inA ? sy * w + sx : -1;
      const oa = inA && m.opA[ai], ob = m.opB[i];
      if (!oa && !ob) continue;
      total++;
      if (oa && ob) {
        const p = i * 4, q = ai * 4;
        if (Math.abs(a[p] - b[q]) + Math.abs(a[p + 1] - b[q + 1]) + Math.abs(a[p + 2] - b[q + 2]) <= 24) good++;
      }
    }
  }
  return total ? good / total : 0;
}

function estimateGlobal(A, B, m) {
  const w = B.width, h = B.height;
  const ca = centroid(m.opA, w, h), cb = centroid(m.opB, w, h);
  if (!ca || !cb) return { dx: 0, dy: 0, quality: 0, zeroQuality: 0 };
  const gx = Math.round(cb.x - ca.x), gy = Math.round(cb.y - ca.y);
  let best = { dx: gx, dy: gy, quality: -1 };
  const R = 2 + Math.ceil(Math.hypot(gx, gy) * 0.15);
  for (let oy = gy - R; oy <= gy + R; oy++) {
    for (let ox = gx - R; ox <= gx + R; ox++) {
      const q = shiftQuality(A, B, m, ox, oy) - 0.002 * Math.hypot(ox - gx, oy - gy);
      if (q > best.quality) best = { dx: ox, dy: oy, quality: q };
    }
  }
  best.zeroQuality = shiftQuality(A, B, m, 0, 0);
  return best;
}

function regionVector(m, w, h) {
  const ca = centroid(m.chA, w, h), cb = centroid(m.chB, w, h);
  if (!cb) return { dx: 0, dy: 0 };
  if (!ca) return { dx: 0, dy: 0 }; // something appeared out of nowhere: no direction to smear along
  return { dx: cb.x - ca.x, dy: cb.y - ca.y };
}

/**
 * Block matching: for every block of B containing changed pixels, find where those pixels came from in A.
 * Only B's changed pixels are compared, and A pixels that didn't change are a poor source (they're still there).
 */
function blockMatch(A, B, m, opt) {
  const w = B.width, h = B.height, a = A.data, b = B.data;
  const bs = opt.blockSize > 0 ? opt.blockSize : Math.max(3, Math.min(8, Math.round(Math.max(w, h) / 12)));
  const R = opt.searchRadius > 0 ? opt.searchRadius : Math.max(4, Math.min(160, Math.ceil(Math.max(w, h) * 0.6)));
  const bw = Math.ceil(w / bs), bh = Math.ceil(h / bs);
  const blocks = [];
  const cost = (px, ox, oy, limit) => {
    let c = 0;
    for (let k = 0; k < px.length; k++) {
      const i = px[k];
      const x = i % w, y = (i / w) | 0;
      const sx = x - ox, sy = y - oy;
      if (sx < 0 || sy < 0 || sx >= w || sy >= h) { c += 1; }
      else {
        const ai = sy * w + sx;
        if (!m.opA[ai]) c += 1;
        else {
          const p = i * 4, q = ai * 4;
          const diff = Math.max(Math.abs(a[q] - b[p]), Math.abs(a[q + 1] - b[p + 1]), Math.abs(a[q + 2] - b[p + 2])) / 255;
          c += Math.min(1, diff * 2) * 0.85 + (m.chA[ai] ? 0 : 0.35);
        }
      }
      if (c > limit) return c;
    }
    return c;
  };
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      const px = [];
      for (let y = by * bs; y < Math.min(h, (by + 1) * bs); y++)
        for (let x = bx * bs; x < Math.min(w, (bx + 1) * bs); x++)
          if (m.chB[y * w + x]) px.push(y * w + x);
      if (!px.length) continue;
      const lambda = 0.12 * px.length / R;
      let best = { ox: 0, oy: 0, c: Infinity, raw: Infinity };
      const step = R > 10 ? 2 : 1;
      const FINE = 6; // small moves are searched pixel by pixel; large ones coarse-then-refine
      const tryOffset = (ox, oy) => {
        if (ox === 0 && oy === 0) return; // changed pixels can't come from the same spot
        const pen = lambda * Math.hypot(ox, oy);
        const raw = cost(px, ox, oy, best.c - pen);
        if (raw + pen < best.c) best = { ox, oy, c: raw + pen, raw };
      };
      const fine = Math.min(FINE, R);
      for (let oy = -fine; oy <= fine; oy++) for (let ox = -fine; ox <= fine; ox++) tryOffset(ox, oy);
      for (let oy = -R; oy <= R; oy += step) {
        for (let ox = -R; ox <= R; ox += step) {
          if (Math.abs(ox) <= fine && Math.abs(oy) <= fine) continue;
          tryOffset(ox, oy);
        }
      }
      if (step > 1) {
        const cx = best.ox, cy = best.oy;
        for (let oy = cy - 1; oy <= cy + 1; oy++) for (let ox = cx - 1; ox <= cx + 1; ox++) {
          if ((ox === 0 && oy === 0) || (ox === cx && oy === cy)) continue;
          const pen = lambda * Math.hypot(ox, oy);
          const raw = cost(px, ox, oy, best.c - pen);
          if (raw + pen < best.c) best = { ox, oy, c: raw + pen, raw };
        }
      }
      blocks.push({ bx, by, px, dx: best.ox, dy: best.oy, conf: 1 - best.raw / px.length });
    }
  }
  return { blocks, bs, bw, bh, R };
}


/** Cost of explaining B pixel i as coming from A at (sx, sy). Shared by block matching and rotation fitting. */
function pixelCost(A, B, m, i, sx, sy) {
  const w = B.width, h = B.height;
  if (sx < 0 || sy < 0 || sx >= w || sy >= h) return 1;
  const ai = sy * w + sx;
  if (!m.opA[ai]) return 1;
  const a = A.data, b = B.data, p = i * 4, q = ai * 4;
  const diff = Math.max(Math.abs(a[q] - b[p]), Math.abs(a[q + 1] - b[p + 1]), Math.abs(a[q + 2] - b[p + 2])) / 255;
  return Math.min(1, diff * 2) * 0.85 + (m.chA[ai] ? 0 : 0.35);
}

/** pixelCost, forgiving 1-pixel misalignment (rotated pixel art never lands exactly on the grid). */
function pixelCostNear(A, B, m, i, sx, sy) {
  let best = pixelCost(A, B, m, i, sx, sy);
  if (best === 0) return 0;
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    if (!dx && !dy) continue;
    const c = pixelCost(A, B, m, i, sx + dx, sy + dy) + 0.1;
    if (c < best) best = c;
  }
  return best;
}

/**
 * Fit a rotation about a pivot to the changed pixels (sword swings, punches, kicks).
 * The pivot is searched around the points where the moving part touches pixels that stayed still (the "joint").
 * Returns { cx, cy, theta, cost } (theta: radians, A → B) or null.
 */
function fitRotation(A, B, m) {
  const w = B.width, h = B.height, n = w * h;
  const SB = [];
  for (let i = 0; i < n; i++) if (m.chB[i]) SB.push(i);
  if (SB.length < 4) return null;
  // joints: changed pixels next to pixels that are opaque and unchanged in both frames
  let jx = 0, jy = 0, jn = 0;
  const still = i => m.opA[i] && m.opB[i] && !m.chA[i] && !m.chB[i];
  for (let i = 0; i < n; i++) {
    if (!m.chA[i] && !m.chB[i]) continue;
    const x = i % w, y = (i / w) | 0;
    if ((x > 0 && still(i - 1)) || (x < w - 1 && still(i + 1)) || (y > 0 && still(i - w)) || (y < h - 1 && still(i + w))) { jx += x; jy += y; jn++; }
  }
  if (jn < 2) return null;
  const c0x = jx / jn, c0y = jy / jn;
  // subsample pixels for the search, all pixels for the final cost
  const step = Math.max(1, Math.floor(SB.length / 160));
  const sample = SB.filter((_, k) => k % step === 0);
  const costOf = (px, cx, cy, th, limit = Infinity) => {
    const cs = Math.cos(-th), sn = Math.sin(-th);
    let c = 0;
    for (const i of px) {
      const x = i % w - cx, y = ((i / w) | 0) - cy;
      c += pixelCostNear(A, B, m, i, Math.round(cx + x * cs - y * sn), Math.round(cy + x * sn + y * cs));
      if (c > limit) return c;
    }
    return c;
  };
  let best = { cx: c0x, cy: c0y, theta: 0, c: Infinity };
  const R = 6;
  for (let oy = -R; oy <= R; oy += 2) for (let ox = -R; ox <= R; ox += 2) {
    for (let deg = -180; deg < 180; deg += 4) {
      if (Math.abs(deg) < 8) continue;
      const th = deg * Math.PI / 180;
      const c = costOf(sample, c0x + ox, c0y + oy, th, best.c);
      if (c < best.c) best = { cx: c0x + ox, cy: c0y + oy, theta: th, c };
    }
  }
  // refine pivot (1 px) and angle (1°)
  const base = best;
  for (let oy = -2; oy <= 2; oy++) for (let ox = -2; ox <= 2; ox++) for (let dd = -4; dd <= 4; dd++) {
    const th = base.theta + dd * Math.PI / 180;
    const c = costOf(sample, base.cx + ox, base.cy + oy, th, best.c);
    if (c < best.c) best = { cx: base.cx + ox, cy: base.cy + oy, theta: th, c };
  }
  return { cx: best.cx, cy: best.cy, theta: best.theta, cost: costOf(SB, best.cx, best.cy, best.theta) / SB.length };
}

function median(arr) {
  const s = arr.slice().sort((p, q) => p - q);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/**
 * Analyse the move from frame A to frame B.
 * Returns { method, moving (Uint8Array over B), fx, fy (Float32Array per pixel), score, dir, thickness, gap,
 *           movingCount, vectors (for display), mean }
 */
export function analyzePair(A, B, opt = {}) {
  const w = B.width, h = B.height, n = w * h;
  const o = {
    method: 'auto', lockStatic: true, colorTolerance: 0, blockSize: 0, searchRadius: 0,
    smoothing: true, minConfidence: 0.45, minPixels: 4, arcs: true, ...opt,
  };
  const m = masks(A, B, o.colorTolerance);
  const fx = new Float32Array(n), fy = new Float32Array(n);
  const moving = new Uint8Array(n);
  const vectors = [];
  let method = o.method;
  let changedCount = 0;
  let rotation = null;
  for (let i = 0; i < n; i++) changedCount += m.chB[i];

  let global = null;
  if (method === 'auto' || method === 'whole') global = estimateGlobal(A, B, m);
  if (method === 'auto') {
    const shifted = global && (global.dx || global.dy);
    method = shifted && global.quality > 0.5 && global.quality - global.zeroQuality > 0.25 ? 'whole' : 'parts';
  }

  if (changedCount === 0 && method !== 'whole') {
    return finish();
  }

  if (method === 'whole') {
    for (let i = 0; i < n; i++) if (m.opB[i]) { fx[i] = global.dx; fy[i] = global.dy; }
    const c = centroid(m.opB, w, h);
    if (c) vectors.push({ x: c.x, y: c.y, dx: global.dx, dy: global.dy });
  } else if (method === 'region') {
    const v = regionVector(m, w, h);
    for (let i = 0; i < n; i++) if (m.chB[i]) { fx[i] = v.dx; fy[i] = v.dy; }
    if (!o.lockStatic) for (let i = 0; i < n; i++) if (m.opB[i] && !m.chB[i]) { fx[i] = v.dx; fy[i] = v.dy; }
    const c = centroid(m.chB, w, h);
    if (c) vectors.push({ x: c.x, y: c.y, dx: v.dx, dy: v.dy });
  } else {
    const bm = blockMatch(A, B, m, o);
    const fallback = regionVector(m, w, h);
    const grid = new Map(bm.blocks.map(bl => [bl.by * bm.bw + bl.bx, bl]));
    for (const bl of bm.blocks) {
      if (bl.conf < o.minConfidence) { bl.dx = fallback.dx; bl.dy = fallback.dy; bl.fallback = true; }
    }
    if (o.smoothing) {
      const sm = bm.blocks.map(bl => {
        const xs = [], ys = [];
        for (let yy = -1; yy <= 1; yy++) for (let xx = -1; xx <= 1; xx++) {
          const nb = grid.get((bl.by + yy) * bm.bw + bl.bx + xx);
          if (nb && bl.bx + xx >= 0 && bl.bx + xx < bm.bw) { xs.push(nb.dx); ys.push(nb.dy); }
        }
        return xs.length >= 3 ? { dx: median(xs), dy: median(ys) } : { dx: bl.dx, dy: bl.dy };
      });
      bm.blocks.forEach((bl, i) => { bl.dx = sm[i].dx; bl.dy = sm[i].dy; });
    }
    for (const bl of bm.blocks) {
      for (const i of bl.px) { fx[i] = bl.dx; fy[i] = bl.dy; }
      if (!o.lockStatic) {
        for (let y = bl.by * bm.bs; y < Math.min(h, (bl.by + 1) * bm.bs); y++)
          for (let x = bl.bx * bm.bs; x < Math.min(w, (bl.bx + 1) * bm.bs); x++) {
            const i = y * w + x;
            if (m.opB[i]) { fx[i] = bl.dx; fy[i] = bl.dy; }
          }
      }
      vectors.push({ x: (bl.bx + 0.5) * bm.bs, y: (bl.by + 0.5) * bm.bs, dx: bl.dx, dy: bl.dy, fallback: !!bl.fallback });
    }
  }
  if (o.arcs && method !== 'whole' && changedCount >= o.minPixels) tryRotation();
  return finish();

  // Replace straight vectors with a rotation when it explains the changed pixels clearly better.
  function tryRotation() {
    const fit = fitRotation(A, B, m);
    if (!fit || Math.abs(fit.theta) < (12 * Math.PI) / 180) return;
    let tc = 0, cnt = 0;
    for (let i = 0; i < n; i++) {
      if (!m.chB[i]) continue;
      tc += pixelCostNear(A, B, m, i, Math.round(i % w - fx[i]), Math.round(((i / w) | 0) - fy[i]));
      cnt++;
    }
    const transCost = cnt ? tc / cnt : 1;
    // A rigid shift of the whole changed area is the simplest explanation; a rotation must clearly beat it.
    const rv = regionVector(m, w, h);
    let rc = 0;
    for (let i = 0; i < n; i++) if (m.chB[i]) rc += pixelCostNear(A, B, m, i, Math.round(i % w - rv.dx), Math.round(((i / w) | 0) - rv.dy));
    const regionCost = cnt ? rc / cnt : 1;
    if (!(fit.cost < regionCost * 0.8)) return;
    // Small turns must be clearly better than straight vectors. For big turns block matching can't really follow
    // the shape (it has many free vectors and overfits), so a rotation (3 numbers) wins when roughly as good.
    const big = Math.abs(fit.theta) >= (40 * Math.PI) / 180;
    if (!(fit.cost < transCost * (big ? 1.2 : 0.85) && fit.cost < 0.5)) return;
    const cs = Math.cos(-fit.theta), sn = Math.sin(-fit.theta);
    for (let i = 0; i < n; i++) {
      const use = o.lockStatic ? m.chB[i] : (m.chB[i] || (m.opB[i] && (fx[i] || fy[i])));
      if (!use) { if (o.lockStatic) { fx[i] = 0; fy[i] = 0; } continue; }
      const x = i % w - fit.cx, y = ((i / w) | 0) - fit.cy;
      const px = fit.cx + x * cs - y * sn, py = fit.cy + x * sn + y * cs;
      fx[i] = (i % w) - px; fy[i] = ((i / w) | 0) - py;
    }
    rotation = { cx: fit.cx, cy: fit.cy, theta: fit.theta };
    method = 'arc';
    vectors.length = 0;
    for (let i = 0; i < n; i += 1) {
      if (!m.chB[i]) continue;
      const x = i % w, y = (i / w) | 0;
      if (x % 4 === 0 && y % 4 === 0) vectors.push({ x, y, dx: fx[i], dy: fy[i] });
    }
    vectors.push({ x: fit.cx, y: fit.cy, dx: 0, dy: 0, pivot: true });
  }

  function finish() {
    let count = 0, sx = 0, sy = 0;
    const mags = [];
    for (let i = 0; i < n; i++) {
      if (!m.opB[i]) continue;
      const mg = Math.hypot(fx[i], fy[i]);
      if (mg >= 0.5) { moving[i] = 1; count++; sx += fx[i]; sy += fy[i]; mags.push(mg); }
    }
    let score = 0, dir = { x: 1, y: 0 }, thickness = 1, mean = { x: 0, y: 0 };
    if (count >= o.minPixels) {
      mags.sort((p, q) => p - q);
      score = mags[Math.min(mags.length - 1, Math.floor(mags.length * 0.75))];
      mean = { x: sx / count, y: sy / count };
      let ml = Math.hypot(mean.x, mean.y);
      if (ml < 0.25 * score) {
        // Vectors cancel out (e.g. a spin): use the direction of the longest vector instead.
        let bi = -1, bm = 0;
        for (let i = 0; i < n; i++) if (moving[i]) { const mg = Math.hypot(fx[i], fy[i]); if (mg > bm) { bm = mg; bi = i; } }
        if (bi >= 0) dir = { x: fx[bi] / bm, y: fy[bi] / bm };
      } else dir = { x: mean.x / ml, y: mean.y / ml };
      // thickness along the motion = moving pixel count / extent across the motion
      let lo = Infinity, hi = -Infinity;
      for (let i = 0; i < n; i++) if (moving[i]) {
        const x = i % w, y = (i / w) | 0;
        const v = -dir.y * x + dir.x * y;
        if (v < lo) lo = v; if (v > hi) hi = v;
      }
      thickness = Math.max(1, count / Math.max(1, hi - lo + 1));
    } else {
      moving.fill(0);
      count = 0;
    }
    return {
      method, moving, fx, fy, movingCount: count, score, dir, mean, thickness,
      gap: score / thickness, vectors, width: w, height: h, rotation,
    };
  }
}
