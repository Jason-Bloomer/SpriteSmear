// Background worker: keeps the source frames and the motion-analysis cache, runs the pipeline on request.
import { Raster } from '../core/raster.js';
import { processAnimation } from '../core/pipeline.js';
import { slimResult } from './slim.js';

let frames = [], durations = [];
const cache = {};

self.onmessage = e => {
  const m = e.data;
  if (m.type === 'frames') {
    frames = m.frames.map(f => new Raster(f.w, f.h, new Uint8ClampedArray(f.buffer)));
    durations = m.durations;
    cache.key = null; cache.analyses = null;
    return;
  }
  if (m.type === 'process') {
    try {
      const t0 = performance.now();
      const res = processAnimation(frames, m.durations || durations, m.settings, { overrides: m.overrides, palette: m.palette, cache });
      const { payload, transfer } = slimResult(res);
      payload.ms = Math.round(performance.now() - t0);
      self.postMessage({ type: 'result', id: m.id, ...payload }, transfer);
    } catch (err) {
      self.postMessage({ type: 'error', id: m.id, message: String(err && err.stack || err) });
    }
  }
};
