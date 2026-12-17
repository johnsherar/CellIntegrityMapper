/**
 * A small PNG decoder for non-interlaced 8-bit RGB and RGBA images, which is what
 * elevation tiles use. It inflates with the platform's DecompressionStream and needs no
 * canvas: a canvas may colour-manage an image, which would corrupt values encoded in its
 * pixels.
 */
export interface Png {
  width: number;
  height: number;
  /** Bytes per pixel: 3 for RGB, 4 for RGBA. */
  channels: 3 | 4;
  /** The pixels row by row, `channels` bytes each. */
  data: Uint8Array;
}

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

async function inflate(parts: Uint8Array[]): Promise<Uint8Array> {
  const stream = new Blob(parts as BlobPart[]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Reverses the PNG row filters in place: `raw` holds each row's filter byte, then the row. */
function unfilter(raw: Uint8Array, width: number, height: number, bpp: number): Uint8Array {
  const stride = width * bpp;
  const out = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const row = y * stride;
    const up = row - stride; // the row above, in `out`
    switch (filter) {
      case 0: // None
        out.set(raw.subarray(src, src + stride), row);
        break;
      case 1: // Sub
        for (let i = 0; i < stride; i++) out[row + i] = raw[src + i] + (i >= bpp ? out[row + i - bpp] : 0);
        break;
      case 2: // Up
        for (let i = 0; i < stride; i++) out[row + i] = raw[src + i] + (y > 0 ? out[up + i] : 0);
        break;
      case 3: // Average
        for (let i = 0; i < stride; i++) {
          const a = i >= bpp ? out[row + i - bpp] : 0;
          const b = y > 0 ? out[up + i] : 0;
          out[row + i] = raw[src + i] + ((a + b) >> 1);
        }
        break;
      case 4: // Paeth
        for (let i = 0; i < stride; i++) {
          const a = i >= bpp ? out[row + i - bpp] : 0;
          const b = y > 0 ? out[up + i] : 0;
          const c = y > 0 && i >= bpp ? out[up + i - bpp] : 0;
          const p = a + b - c;
          const pa = Math.abs(p - a);
          const pb = Math.abs(p - b);
          const pc = Math.abs(p - c);
          out[row + i] = raw[src + i] + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
        }
        break;
      default:
        throw new Error(`Damaged PNG image (row filter ${filter}).`);
    }
  }
  return out;
}

export async function decodePng(input: ArrayBuffer | Uint8Array): Promise<Png> {
  const b = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (b.length < 8 || SIGNATURE.some((v, i) => b[i] !== v)) throw new Error('Not a PNG image.');
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let width = 0;
  let height = 0;
  let channels: 3 | 4 = 3;
  const idat: Uint8Array[] = [];
  for (let off = 8; off + 8 <= b.length; ) {
    const len = view.getUint32(off);
    const type = String.fromCharCode(b[off + 4], b[off + 5], b[off + 6], b[off + 7]);
    const body = b.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      width = view.getUint32(off + 8);
      height = view.getUint32(off + 12);
      const [depth, colour, , , interlace] = body.subarray(8, 13);
      if (depth !== 8 || (colour !== 2 && colour !== 6) || interlace !== 0) {
        throw new Error(`Unsupported PNG image (bit depth ${depth}, colour type ${colour}, interlace ${interlace}).`);
      }
      channels = colour === 6 ? 4 : 3;
    } else if (type === 'IDAT') {
      idat.push(body);
    } else if (type === 'IEND') {
      break;
    }
    off += 12 + len;
  }
  if (!width || !height || !idat.length) throw new Error('Incomplete PNG image.');
  const raw = await inflate(idat);
  if (raw.length < height * (width * channels + 1)) throw new Error('Truncated PNG image.');
  return { width, height, channels, data: unfilter(raw, width, height, channels) };
}
