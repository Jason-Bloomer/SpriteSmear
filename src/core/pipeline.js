// Orchestration: analyse every transition, decide which are fast, render smeared frames, build the output timeline.
import { pad } from './raster.js';
import { analyzePair } from './motion.js';
import { Palette, extractPalette } from './palette.js';
import { normalizeSettings } from './settings.js';
import { Layer, movingPixels, drawSmear, drawMultiples, drawLines, drawGhosts, basePose, compose } from './effects.js';

export function transitionCount(n, loop) {
  if (n < 2) return 0;
  return loop ? n : n - 1;
}

export function analysisKey(s) {
  return JSON.stringify([s.detect.method, s.detect.lockStatic, s.detect.colorTolerance, s.detect.blockSize,
    s.detect.searchRadius, s.detect.smoothing, s.detect.minConfidence, s.detect.minPixels, s.detect.arcs, s.output.margin, s.input.loop]);
}

export function computeAnalyses(frames, s) {
  const n = frames.length, T = transitionCount(n, s.input.loop);
  const opt = {
    method: s.detect.method, lockStatic: s.detect.lockStatic, colorTolerance: s.detect.colorTolerance,
    blockSize: s.detect.blockSize, searchRadius: s.detect.searchRadius, smoothing: s.detect.smoothing,
    minConfidence: s.detect.minConfidence, minPixels: s.detect.minPixels, arcs: s.detect.arcs,
  };
  const out = [];
  for (let i = 0; i < T; i++) out.push(analyzePair(frames[i], frames[(i + 1) % n], opt));
  return out;
}

/** Threshold value for "auto" mode from sensitivity (0..1): 0.5 → moved exactly its own thickness. */
export function autoThreshold(sensitivity) {
  return Math.pow(2, (0.5 - sensitivity) * 4);
}

/** Decide which transitions are fast. Returns per-transition { value, threshold, level, auto, flagged, eligible }. */
export function detectFast(analyses, durations, s, overrides = {}) {
  const d = s.detect;
  const res = analyses.map((an, i) => {
    const eligible = an.movingCount >= d.minPixels && an.score >= d.minMove;
    let value, threshold;
    switch (d.threshold) {
      case 'pxPerFrame': value = an.score; threshold = d.pxPerFrame; break;
      case 'pxPerSec': value = an.score / Math.max(0.001, (durations[i] || 100) / 1000); threshold = d.pxPerSec; break;
      case 'topN': value = an.gap; threshold = Infinity; break;
      default: value = an.gap; threshold = autoThreshold(d.sensitivity);
    }
    return { value, threshold, eligible, score: an.score, gap: an.gap, method: an.method };
  });
  if (d.threshold === 'topN') {
    const ranked = res.map((r, i) => [r, i]).filter(([r]) => r.eligible).sort((a, b) => b[0].value - a[0].value);
    const cut = ranked.length ? ranked[Math.min(d.topN, ranked.length) - 1][0].value : Infinity;
    for (const r of res) r.threshold = cut;
  }
  res.forEach((r, i) => {
    r.level = r.threshold > 0 && Number.isFinite(r.threshold) ? r.value / r.threshold : 0;
    r.auto = r.eligible && r.value >= r.threshold;
    const ov = overrides[i];
    r.override = ov?.mode && ov.mode !== 'auto' ? ov.mode : null;
    r.flagged = r.override === 'on' ? true : r.override === 'off' ? false : r.auto;
  });
  return res;
}

function applyOverrideToAnalysis(an, ov) {
  if (!ov || ov.angle === null || ov.angle === undefined || ov.angle === '') return an;
  const rad = (Number(ov.angle) * Math.PI) / 180;
  const ux = Math.cos(rad), uy = Math.sin(rad);
  const fx = new Float32Array(an.fx.length), fy = new Float32Array(an.fy.length);
  for (let i = 0; i < an.moving.length; i++) {
    if (!an.moving[i]) continue;
    const m = Math.hypot(an.fx[i], an.fy[i]);
    fx[i] = ux * m; fy[i] = uy * m;
  }
  return { ...an, fx, fy, dir: { x: ux, y: uy }, mean: { x: ux * an.score, y: uy * an.score }, rotation: null };
}

function wants(applyTo, kind) {
  return applyTo === 'both' || applyTo === kind;
}

/**
 * Render one generated frame for transition ti (A = frames[ti] → B = frames[ti+1]).
 * kind: 'inbetween' (t in (0,1)) or 'destination' (B with effects painted on).
 */
export function renderFrame(frames, ti, an, s, ctxBase, kind, t) {
  const n = frames.length;
  const A = frames[ti], bIndex = (ti + 1) % n, B = frames[bIndex];
  const ctx = { ...ctxBase, transition: ti, an };
  const w = B.width, h = B.height;
  let geo, base;
  if (kind === 'destination') {
    geo = { hFrac: 0, sb: 1, sa: 0, covered: true };
    base = B;
  } else {
    const mode = s.output.base;
    if (mode === 'next') geo = { hFrac: 0, sb: 1, sa: 0 };
    else if (mode === 'previous') geo = { hFrac: 1, sb: 0, sa: 1 };
    else geo = { hFrac: 1 - t, sb: t, sa: 1 - t };
    geo.covered = mode !== 'none';
    base = basePose(A, B, an, mode, geo.hFrac);
  }
  const P = movingPixels(B, an);
  const back = new Layer(w, h, ctx);
  const front = new Layer(w, h, ctx);
  if (s.ghosts.enabled && wants(s.ghosts.applyTo, kind)) drawGhosts(back, ctx, frames, bIndex, B);
  if (s.multiples.enabled && wants(s.multiples.applyTo, kind)) drawMultiples(back, P, ctx, geo, B, an);
  if (s.lines.enabled && wants(s.lines.applyTo, kind)) drawLines(back, P, ctx, geo, an);
  if (s.smear.enabled && wants(s.smear.applyTo, kind)) drawSmear(s.smear.layer === 'front' ? front : back, P, ctx, geo);
  return compose(back.r, base, front.r);
}

/**
 * Full pipeline.
 * @param srcFrames Raster[] (same size)
 * @param durations ms per source frame
 * @param settings  partial or full settings object
 * @param opts { overrides: {[ti]: {mode, strength, angle, inbetweens}}, palette: [[r,g,b]] | null, cache: {key, analyses} }
 */
export function processAnimation(srcFrames, durations, settings, opts = {}) {
  const s = normalizeSettings(settings);
  const overrides = opts.overrides || {};
  const margin = s.output.margin;
  const frames = margin ? srcFrames.map(f => pad(f, margin)) : srcFrames;
  const n = frames.length;

  const key = analysisKey(s);
  let analyses;
  if (opts.cache && opts.cache.key === key && opts.cache.analyses) analyses = opts.cache.analyses;
  else {
    analyses = computeAnalyses(frames, s);
    if (opts.cache) { opts.cache.key = key; opts.cache.analyses = analyses; }
  }
  const detection = detectFast(analyses, durations, s, overrides);

  const palColors = opts.palette && opts.palette.length ? opts.palette : extractPalette(srcFrames, s.palette.maxColors);
  const pal = new Palette(palColors, { metric: s.palette.metric });
  const ctxBase = {
    s, pal, lock: s.palette.lock, dither: s.palette.dither, seed: s.output.seed,
    intensity: s.quick.intensity, loop: s.input.loop, strength: 1,
  };

  const T = analyses.length;
  const paint = s.output.mode === 'paint' || s.output.mode === 'both';
  const insert = s.output.mode === 'insert' || s.output.mode === 'both';
  const eff = analyses.map((an, i) => applyOverrideToAnalysis(an, overrides[i]));
  const strength = i => (overrides[i] && Number.isFinite(+overrides[i].strength) && overrides[i].strength !== '' ? +overrides[i].strength : 1);

  const out = [];
  for (let i = 0; i < n; i++) {
    const dur = durations[i] ?? 100;
    const prevT = i > 0 ? i - 1 : (T === n ? n - 1 : -1);
    let raster = frames[i], kind = 'source';
    if (paint && prevT >= 0 && prevT < T && detection[prevT].flagged && eff[prevT].movingCount > 0) {
      raster = renderFrame(frames, prevT, eff[prevT], s, { ...ctxBase, strength: strength(prevT) }, 'destination', 1);
      kind = 'painted';
    }
    const hasInsert = insert && i < T && detection[i].flagged && eff[i].movingCount > 0;
    if (!hasInsert) {
      out.push({ raster, duration: dur, kind, source: i, transition: kind === 'painted' ? prevT : null });
      continue;
    }
    const ovK = overrides[i]?.inbetweens;
    const K = Number.isFinite(+ovK) && ovK !== null && ovK !== '' && +ovK > 0 ? Math.min(8, +ovK | 0) : s.output.inbetweens;
    let srcDur = dur, ibDur;
    if (s.output.timing === 'fixed') ibDur = s.output.fixedMs;
    else if (s.output.timing === 'match') ibDur = dur;
    else {
      const borrowed = dur * s.output.splitFraction;
      srcDur = Math.max(1, Math.round(dur - borrowed));
      ibDur = Math.max(1, borrowed / K);
    }
    out.push({ raster, duration: srcDur, kind, source: i, transition: kind === 'painted' ? prevT : null });
    for (let k = 1; k <= K; k++) {
      const t = k / (K + 1);
      out.push({
        raster: renderFrame(frames, i, eff[i], s, { ...ctxBase, strength: strength(i) }, 'inbetween', t),
        duration: Math.max(1, Math.round(ibDur)), kind: 'inbetween', source: i, transition: i, t,
      });
    }
  }
  return { frames: out, analyses, detection, palette: pal.colors, sourceFrames: frames, margin };
}
