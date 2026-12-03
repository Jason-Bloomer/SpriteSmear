// Convert a pipeline result into a plain, transferable message (pixel buffers copied, analyses summarized).
export function slimResult(res) {
  const transfer = [];
  const frames = res.frames.map(f => {
    const buffer = f.raster.data.slice().buffer;
    transfer.push(buffer);
    return { w: f.raster.width, h: f.raster.height, buffer, duration: f.duration, kind: f.kind, source: f.source, transition: f.transition, t: f.t ?? null };
  });
  const analyses = res.analyses.map(a => ({
    method: a.method, score: a.score, thickness: a.thickness, gap: a.gap, dir: a.dir,
    movingCount: a.movingCount, vectors: a.vectors,
  }));
  return { payload: { frames, analyses, detection: res.detection, palette: res.palette, margin: res.margin }, transfer };
}
