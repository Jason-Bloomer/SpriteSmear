// File loading / saving in the renderer. Uses Electron's native dialogs when available, browser downloads otherwise.
import { Raster } from '../core/raster.js';
import { decodeGif } from '../core/gif.js';
import { parsePaletteText, paletteFromImage } from '../core/palette.js';

export async function decodeImageBlob(blob) {
  const bmp = await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  const c = new OffscreenCanvas(bmp.width, bmp.height);
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(bmp, 0, 0);
  const id = g.getImageData(0, 0, bmp.width, bmp.height);
  bmp.close?.();
  return new Raster(id.width, id.height, new Uint8ClampedArray(id.data));
}

/** Read a dropped/opened File into a source description. */
export async function readSpriteFile(file) {
  const buf = new Uint8Array(await file.arrayBuffer());
  const isGif = buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46;
  if (isGif) {
    const g = decodeGif(buf);
    if (g.frames.length > 1) return { name: file.name, kind: 'gif', gifFrames: g.frames };
    return { name: file.name, kind: 'image', raster: g.frames[0].raster };
  }
  return { name: file.name, kind: 'image', raster: await decodeImageBlob(new Blob([buf])) };
}

export async function readPaletteFile(file) {
  if (/\.(png|gif|jpe?g|webp|bmp)$/i.test(file.name)) {
    const src = await readSpriteFile(file);
    const r = src.kind === 'gif' ? src.gifFrames[0].raster : src.raster;
    return paletteFromImage(r);
  }
  return parsePaletteText(await file.text());
}

export async function encodePng(raster) {
  const c = new OffscreenCanvas(raster.width, raster.height);
  const g = c.getContext('2d');
  g.putImageData(new ImageData(new Uint8ClampedArray(raster.data), raster.width, raster.height), 0, 0);
  const blob = await c.convertToBlob({ type: 'image/png' });
  return new Uint8Array(await blob.arrayBuffer());
}

export function rasterToBitmap(raster) {
  return createImageBitmap(new ImageData(new Uint8ClampedArray(raster.data), raster.width, raster.height));
}

const api = window.smearApp || null;
export const isElectron = !!api;

function download(name, data, type) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/** Save a file (+ sidecars with the same name stem). Returns a description of where it went, or null if cancelled. */
export async function saveFile({ title, name, data, type, filters, sidecars = [] }) {
  if (api) {
    const res = await api.saveFile({ title, defaultPath: name, filters, data, sidecars });
    return res ? res.path : null;
  }
  download(name, data, type);
  const stem = name.replace(/\.[^.]+$/, '');
  for (const s of sidecars) download(stem + s.ext, s.data, s.type || 'application/octet-stream');
  return 'Downloads';
}

export async function saveFolder({ title, files }) {
  if (api) {
    const res = await api.saveFolder({ title, files });
    return res ? res.dir : null;
  }
  for (const f of files) download(f.name, f.data, 'image/png');
  return 'Downloads';
}

export function onMenu(cb) { if (api) api.onMenu(cb); }

/** Files the app was launched with (e.g. from the Explorer right-click menu), as File objects. */
export function onOpenFiles(cb) {
  if (api && api.onOpenFiles) api.onOpenFiles(({ files, append }) => cb(files.map(f => new File([f.data], f.name)), append));
}
