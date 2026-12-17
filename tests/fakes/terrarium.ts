/**
 * Builds Terrarium elevation tiles (PNG) for tests: the reverse of the app's decoder. The
 * encoder uses each of the five PNG row filters in turn and splits the data over several
 * IDAT chunks, so a decode exercises all of them.
 */
import type { LatLon } from '../../src/types';

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + body.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, body.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(body, 8);
  view.setUint32(8 + body.length, crc32(out.subarray(4, 8 + body.length)));
  return out;
}

async function deflate(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

/** Encodes 8-bit RGB (3 channels) or RGBA (4) pixels as a PNG file. */
export async function encodePng(width: number, height: number, channels: 3 | 4, pixels: Uint8Array, idatSize = 4096): Promise<Uint8Array> {
  const stride = width * channels;
  const raw = new Uint8Array(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    const filter = y % 5;
    raw[y * (stride + 1)] = filter;
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? pixels[y * stride + i - channels] : 0;
      const b = y > 0 ? pixels[(y - 1) * stride + i] : 0;
      const c = y > 0 && i >= channels ? pixels[(y - 1) * stride + i - channels] : 0;
      let pred = 0;
      if (filter === 1) pred = a;
      else if (filter === 2) pred = b;
      else if (filter === 3) pred = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      raw[y * (stride + 1) + 1 + i] = (pixels[y * stride + i] - pred) & 255;
    }
  }
  const data = await deflate(raw);
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = channels === 4 ? 6 : 2; // colour type
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr)];
  for (let i = 0; i < data.length; i += idatSize) parts.push(chunk('IDAT', data.subarray(i, i + idatSize)));
  parts.push(chunk('IEND', new Uint8Array(0)));
  return concat(parts);
}

/** The centre of pixel (px, py) in tile (x, y) at zoom `z`. */
export function pixelCentre(z: number, x: number, y: number, px: number, py: number): LatLon {
  const n = 256 * 2 ** z;
  const wx = x * 256 + px + 0.5;
  const wy = y * 256 + py + 0.5;
  return { lat: (Math.atan(Math.sinh(Math.PI * (1 - (2 * wy) / n))) * 180) / Math.PI, lon: (wx / n) * 360 - 180 };
}

/** A Terrarium tile whose pixels hold `elevationAt` their centres, in metres. */
export function terrariumTile(z: number, x: number, y: number, elevationAt: (p: LatLon) => number): Promise<Uint8Array> {
  const pixels = new Uint8Array(256 * 256 * 3);
  for (let py = 0; py < 256; py++) {
    for (let px = 0; px < 256; px++) {
      const v = elevationAt(pixelCentre(z, x, y, px, py)) + 32768;
      const o = (py * 256 + px) * 3;
      pixels[o] = Math.floor(v / 256);
      pixels[o + 1] = Math.floor(v) % 256;
      pixels[o + 2] = Math.floor((v - Math.floor(v)) * 256);
    }
  }
  return encodePng(256, 256, 3, pixels);
}

/** Matches a Terrarium tile URL; groups: zoom, x, y. */
export const TERRARIUM_URL = /^https:\/\/s3\.amazonaws\.com\/elevation-tiles-prod\/terrarium\/(\d+)\/(\d+)\/(\d+)\.png$/;
