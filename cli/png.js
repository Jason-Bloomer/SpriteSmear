// PNG read/write for Node (CLI and tests) via pngjs.
import pngjs from 'pngjs';
import { Raster } from '../src/core/raster.js';

const { PNG } = pngjs;

export function readPng(buffer) {
  const png = PNG.sync.read(buffer);
  return new Raster(png.width, png.height, new Uint8ClampedArray(png.data.buffer, png.data.byteOffset, png.data.length).slice());
}

export function writePng(raster) {
  const png = new PNG({ width: raster.width, height: raster.height });
  png.data = Buffer.from(raster.data.buffer, raster.data.byteOffset, raster.data.length);
  return PNG.sync.write(png);
}
