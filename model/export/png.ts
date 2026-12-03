/** A minimal PNG encoder (RGBA8, non-interlaced) that runs anywhere: Bun,
 * browsers and web workers. No dependencies.
 *
 * Compression, in order of preference:
 * 1. `Bun.deflateSync` (raw DEFLATE, wrapped here as zlib) — fast, synchronous;
 * 2. `CompressionStream('deflate')` (zlib format) — browsers/workers, async only;
 * 3. stored (uncompressed) DEFLATE blocks — valid everywhere, synchronous, large.
 * Output is deterministic for a given environment and input. */
import type { TextureMap } from '../types.ts';

const SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

let crcTable: Uint32Array | undefined;
/** CRC-32 (ISO-HDLC / zlib polynomial 0xEDB88320) as used by PNG chunks. */
export function crc32(bytes: Uint8Array, crc = 0): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let c = ~crc >>> 0;
  for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

/** Adler-32 (zlib trailer). */
export function adler32(bytes: Uint8Array): number {
  let a = 1, b = 0;
  const MOD = 65521, CHUNK = 5552;
  for (let i = 0; i < bytes.length;) {
    const end = Math.min(bytes.length, i + CHUNK);
    for (; i < end; i++) { a += bytes[i]; b += a; }
    a %= MOD; b %= MOD;
  }
  return ((b << 16) | a) >>> 0;
}

/** Wraps raw DEFLATE data in a zlib (RFC 1950) container. */
function zlibWrap(raw: Uint8Array, source: Uint8Array): Uint8Array {
  const out = new Uint8Array(raw.length + 6);
  out[0] = 0x78; out[1] = 0x9c;
  out.set(raw, 2);
  const adler = adler32(source);
  out[out.length - 4] = adler >>> 24; out[out.length - 3] = (adler >>> 16) & 0xff;
  out[out.length - 2] = (adler >>> 8) & 0xff; out[out.length - 1] = adler & 0xff;
  return out;
}

/** zlib stream made of stored (uncompressed) blocks: always valid, never small. */
export function zlibStored(data: Uint8Array): Uint8Array {
  const MAX = 65535;
  const blocks = Math.max(1, Math.ceil(data.length / MAX));
  const raw = new Uint8Array(data.length + blocks * 5);
  let o = 0;
  for (let b = 0; b < blocks; b++) {
    const start = b * MAX, len = Math.min(MAX, data.length - start);
    raw[o++] = b === blocks - 1 ? 1 : 0;
    raw[o++] = len & 0xff; raw[o++] = len >>> 8;
    raw[o++] = ~len & 0xff; raw[o++] = (~len >>> 8) & 0xff;
    raw.set(data.subarray(start, start + len), o);
    o += len;
  }
  return zlibWrap(raw, data);
}

type BunDeflate = (data: Uint8Array, options?: { level?: number }) => Uint8Array;
function bunDeflate(): BunDeflate | undefined {
  const bun = (globalThis as { Bun?: { deflateSync?: BunDeflate } }).Bun;
  return typeof bun?.deflateSync === 'function' ? bun.deflateSync : undefined;
}

/** zlib-compress synchronously: Bun's deflate when available, else stored blocks. */
export function zlibSync(data: Uint8Array): Uint8Array {
  const deflate = bunDeflate();
  return deflate ? zlibWrap(deflate(data, { level: 6 }), data) : zlibStored(data);
}

/** zlib-compress: Bun's deflate, else `CompressionStream`, else stored blocks. */
export async function zlib(data: Uint8Array): Promise<Uint8Array> {
  if (bunDeflate() || typeof CompressionStream !== 'function') return zlibSync(data);
  const stream = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** PNG scanlines with per-row adaptive filtering (minimum sum of absolute
 * differences, the libpng heuristic). Each row is prefixed by its filter type. */
export function filterScanlines(data: Uint8Array | Uint8ClampedArray, width: number, height: number): Uint8Array {
  const bpp = 4, stride = width * bpp;
  const out = new Uint8Array(height * (stride + 1));
  const candidate = new Uint8Array(stride);
  const best = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const row = y * stride, prev = row - stride;
    let bestType = 0, bestScore = Infinity;
    for (let type = 0; type < 5; type++) {
      let score = 0;
      for (let i = 0; i < stride; i++) {
        const x = data[row + i];
        const a = i >= bpp ? data[row + i - bpp] : 0;
        const b = y > 0 ? data[prev + i] : 0;
        const c = y > 0 && i >= bpp ? data[prev + i - bpp] : 0;
        let predicted: number;
        switch (type) {
          case 0: predicted = 0; break;
          case 1: predicted = a; break;
          case 2: predicted = b; break;
          case 3: predicted = (a + b) >>> 1; break;
          default: {
            const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
            predicted = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
          }
        }
        const v = (x - predicted) & 0xff;
        candidate[i] = v;
        score += v < 128 ? v : 256 - v;
        if (score >= bestScore) break;
      }
      if (score < bestScore) { bestScore = score; bestType = type; best.set(candidate); }
    }
    out[y * (stride + 1)] = bestType;
    out.set(best, y * (stride + 1) + 1);
  }
  return out;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

function assemble(width: number, height: number, compressed: Uint8Array): Uint8Array {
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, width); view.setUint32(4, height);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 6;  // colour type: RGBA
  ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;  // deflate, adaptive filtering, no interlace
  const parts = [SIGNATURE, chunk('IHDR', ihdr), chunk('IDAT', compressed), chunk('IEND', new Uint8Array())];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

export interface RGBAImage { width: number; height: number; data: Uint8Array | Uint8ClampedArray }

function check(image: RGBAImage) {
  if (!(Number.isInteger(image.width) && Number.isInteger(image.height) && image.width > 0 && image.height > 0)) {
    throw new Error(`PNG: invalid size ${image.width}×${image.height}.`);
  }
  if (image.data.length !== image.width * image.height * 4) throw new Error('PNG: data length is not width × height × 4.');
}

/** Encodes RGBA8 pixels (row 0 first = top of the image) as PNG, synchronously. */
export function encodePNGSync(image: RGBAImage | TextureMap): Uint8Array {
  check(image);
  return assemble(image.width, image.height, zlibSync(filterScanlines(image.data, image.width, image.height)));
}

/** Encodes RGBA8 pixels as PNG; uses `CompressionStream` where Bun is absent. */
export async function encodePNG(image: RGBAImage | TextureMap): Promise<Uint8Array> {
  check(image);
  return assemble(image.width, image.height, await zlib(filterScanlines(image.data, image.width, image.height)));
}
