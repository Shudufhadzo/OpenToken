import { deflateSync } from 'node:zlib';

// An open outline wraps a rising token count. The same drawing supplies the app
// mark and every tray size, with extra contrast for the small Windows icon.
const outline = [[-0.04, -0.66], [-0.40, -0.66], [-0.66, -0.40], [-0.66, 0.36], [-0.41, 0.62], [0.39, 0.62], [0.66, 0.36], [0.66, -0.08]];
const steps = [[-0.34, 0.26], [-0.15, 0.26], [-0.15, 0.07], [0.08, 0.07], [0.08, -0.16], [0.33, -0.16]];

function distance(x, y, line) {
  let best = Infinity;
  for (let i = 1; i < line.length; i++) {
    const [x0, y0] = line[i - 1];
    const dx = line[i][0] - x0, dy = line[i][1] - y0;
    const position = Math.min(1, Math.max(0, ((x - x0) * dx + (y - y0) * dy) / (dx * dx + dy * dy)));
    best = Math.min(best, Math.hypot(x - x0 - position * dx, y - y0 - position * dy));
  }
  return best;
}

function raster(size) {
  const pixels = Buffer.alloc(size * size * 4);
  const samples = [0.2, 0.5, 0.8];
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      let alpha = 0, red = 0, green = 0, blue = 0;
      for (const u of samples) {
        for (const v of samples) {
          const x = (col + u) / size * 2 - 1, y = (row + v) / size * 2 - 1;
          const corner = Math.hypot(Math.max(0, Math.abs(x) - 0.59), Math.max(0, Math.abs(y) - 0.59));
          if (corner > 0.38) continue;
          const tint = Math.round((1 - y) * 7);
          let color = corner > 0.333 ? [39, 105, 87] : [13 + tint, 57 + tint, 47 + tint];
          if (distance(x, y, outline) <= 0.096) color = [224, 255, 241];
          if (distance(x, y, steps) <= 0.071 || Math.hypot(x - 0.51, y + 0.57) < 0.100) color = [121, 240, 184];
          red += color[0];
          green += color[1];
          blue += color[2];
          alpha++;
        }
      }
      if (alpha > 0) pixels.set([red / alpha, green / alpha, blue / alpha, alpha / 9 * 255], (row * size + col) * 4);
    }
  }
  return pixels;
}

export function icon() {
  const sizes = [16, 20, 24, 32, 48, 64];
  const header = Buffer.alloc(6 + sizes.length * 16);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sizes.length, 4);
  const images = [];
  let offset = header.length;
  for (const [index, size] of sizes.entries()) {
    const pixels = raster(size);
    const maskStride = Math.ceil(size / 32) * 4;
    const frame = Buffer.alloc(40 + pixels.length + maskStride * size);
    frame.writeUInt32LE(40, 0);
    frame.writeInt32LE(size, 4);
    frame.writeInt32LE(size * 2, 8);
    frame.writeUInt16LE(1, 12);
    frame.writeUInt16LE(32, 14);
    for (let row = 0; row < size; row++) {
      for (let col = 0; col < size; col++) {
        const source = (row * size + col) * 4;
        const target = 40 + ((size - 1 - row) * size + col) * 4;
        frame.set([pixels[source + 2], pixels[source + 1], pixels[source], pixels[source + 3]], target);
        if (!pixels[source + 3]) frame[40 + pixels.length + (size - 1 - row) * maskStride + Math.floor(col / 8)] |= 128 >> (col % 8);
      }
    }
    const entry = 6 + index * 16;
    header.writeUInt8(size, entry);
    header.writeUInt8(size, entry + 1);
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(frame.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    images.push(frame);
    offset += frame.length;
  }
  return Buffer.concat([header, ...images]);
}

function pngChunk(type, payload) {
  const chunk = Buffer.alloc(payload.length + 12);
  chunk.writeUInt32BE(payload.length, 0);
  chunk.write(type, 4, 4, 'ascii');
  payload.copy(chunk, 8);
  let crc = 0xffffffff;
  for (const byte of chunk.subarray(4, -4)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  chunk.writeUInt32BE((crc ^ 0xffffffff) >>> 0, chunk.length - 4);
  return chunk;
}

export function logo() {
  const size = 224;
  const pixels = raster(size);
  const scanlines = Buffer.alloc((size * 4 + 1) * size);
  for (let row = 0; row < size; row++) pixels.copy(scanlines, row * (size * 4 + 1) + 1, row * size * 4, (row + 1) * size * 4);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), pngChunk('IHDR', header), pngChunk('IDAT', deflateSync(scanlines)), pngChunk('IEND', Buffer.alloc(0))]);
}
