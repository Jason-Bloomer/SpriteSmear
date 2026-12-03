// Turning loaded files into frames + durations, and results into an exportable sheet. Shared by app and CLI.
import { Raster, crop, hexToRgb } from './raster.js';
import { sliceSheet, keyOut, cornerColor, packSheet, sheetJson, dropEmpty } from './sheet.js';

/**
 * sources: [{ name, kind: 'image' | 'gif', raster?, gifFrames?: [{raster, delay}] }]
 * Returns { frames, durations, mode: 'sheet'|'files'|'gif', geometry, rects }
 */
export function buildFrames(sources, s) {
  const inp = s.input;
  if (!sources.length) return { frames: [], durations: [], mode: 'none' };
  const key = img => {
    if (inp.keyMode === 'none') return img;
    const c = inp.keyMode === 'auto' ? cornerColor(img) : hexToRgb(inp.keyColor);
    return keyOut(img.clone(), c, inp.keyTolerance);
  };
  const fallbackMs = inp.timing === 'ms' ? inp.frameMs : 1000 / Math.max(1, inp.fps);
  let frames = [], durations = [], mode, geometry = null, rects = null;

  if (sources.length === 1 && sources[0].kind === 'image') {
    mode = 'sheet';
    const res = sliceSheet(key(sources[0].raster), inp);
    frames = res.frames; rects = res.rects; geometry = res.geometry;
    durations = frames.map(() => fallbackMs);
  } else {
    mode = sources.some(x => x.kind === 'gif') ? (sources.length === 1 ? 'gif' : 'files') : 'files';
    for (const src of sources) {
      if (src.kind === 'gif') {
        for (const f of src.gifFrames) {
          frames.push(key(f.raster));
          durations.push(inp.timing === 'source' ? f.delay : fallbackMs);
        }
      } else {
        frames.push(key(src.raster));
        durations.push(fallbackMs);
      }
    }
    // Separate files can differ in size: place them all top-left on the largest canvas.
    const W = Math.max(...frames.map(f => f.width)), H = Math.max(...frames.map(f => f.height));
    frames = frames.map(f => (f.width === W && f.height === H ? f : crop(f, 0, 0, W, H)));
    const kept = dropEmpty(frames, durations, inp.skipEmpty);
    frames = kept.frames; durations = kept.rects;
    const limit = inp.frameCount | 0;
    if (limit > 0 && frames.length > limit) { frames = frames.slice(0, limit); durations = durations.slice(0, limit); }
  }
  return { frames, durations, mode, geometry, rects };
}

export function exportColumns(s, built, outCount) {
  if (s.export.columns > 0) return s.export.columns;
  if (built && built.geometry && built.geometry.rows > 1) return built.geometry.cols;
  return outCount;
}

/** Build the output sheet raster + Aseprite-style JSON for a pipeline result. */
export function buildSheet(result, s, built, imageName = 'sheet.png') {
  const frames = result.frames.map(f => f.raster);
  const pack = packSheet(frames, { columns: exportColumns(s, built, frames.length), padding: s.export.padding });
  const json = s.export.json === 'none' ? null : sheetJson(pack.rects, result.frames, {
    imageName, format: s.export.json, sheetW: pack.raster.width, sheetH: pack.raster.height,
    stem: imageName.replace(/\.png$/i, ''),
  });
  return { raster: pack.raster, json, columns: pack.columns, rows: pack.rows };
}

export function naturalSort(names) {
  return names.slice().sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
}

export { Raster };
