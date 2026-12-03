// Runs the pipeline in a Web Worker (falls back to the main thread if workers are unavailable).
// Only the newest request matters: while one is running, further requests collapse into a single re-run.
import { Raster } from '../core/raster.js';

export class Engine {
  constructor(onResult, onError) {
    this.onResult = onResult;
    this.onError = onError;
    this.seq = 0;
    this.inFlight = null;
    this.queued = null;
    this.frames = null;
    this.inline = null;
    try {
      this.worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
      this.worker.onmessage = e => this._done(e.data);
      this.worker.onerror = e => { e.preventDefault?.(); this._fallback(); };
    } catch {
      this.worker = null;
    }
  }

  async _fallback() {
    if (!this.worker) return;
    console.warn('Worker unavailable, processing on the main thread.');
    this.worker.terminate();
    this.worker = null;
    if (this.frames) this.setFrames(this.frames.frames, this.frames.durations);
    if (this.inFlight) { const req = this.inFlight; this.inFlight = null; this._send(req); }
  }

  setFrames(frames, durations) {
    this.frames = { frames, durations };
    if (this.worker) {
      const payload = frames.map(f => ({ w: f.width, h: f.height, buffer: f.data.slice().buffer }));
      this.worker.postMessage({ type: 'frames', frames: payload, durations }, payload.map(p => p.buffer));
    } else if (this.inline) {
      this.inline.cache = {};
    }
  }

  process(req) {
    req.id = ++this.seq;
    if (this.inFlight) { this.queued = req; return; }
    this._send(req);
  }

  async _send(req) {
    this.inFlight = req;
    if (this.worker) { this.worker.postMessage({ type: 'process', ...req }); return; }
    if (!this.inline) {
      const [{ processAnimation }, { slimResult }] = await Promise.all([import('../core/pipeline.js'), import('./slim.js')]);
      this.inline = { processAnimation, slimResult, cache: {} };
    }
    await new Promise(r => setTimeout(r, 0));
    try {
      const t0 = performance.now();
      const res = this.inline.processAnimation(this.frames.frames, req.durations, req.settings, { overrides: req.overrides, palette: req.palette, cache: this.inline.cache });
      const { payload } = this.inline.slimResult(res);
      payload.ms = Math.round(performance.now() - t0);
      this._done({ type: 'result', id: req.id, ...payload });
    } catch (err) {
      this._done({ type: 'error', id: req.id, message: String(err && err.stack || err) });
    }
  }

  _done(msg) {
    this.inFlight = null;
    if (msg.type === 'error') this.onError(msg.message);
    else {
      msg.frames = msg.frames.map(f => ({ ...f, raster: new Raster(f.w, f.h, new Uint8ClampedArray(f.buffer)) }));
      this.onResult(msg, !!this.queued);
    }
    if (this.queued) { const q = this.queued; this.queued = null; this._send(q); }
  }

  get busy() { return !!this.inFlight; }
}
