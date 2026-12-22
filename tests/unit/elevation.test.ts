import { afterEach, describe, expect, it } from 'vitest';
import { decodePng } from '../../src/lib/png';
import {
  elevations,
  resetTerrainCache,
  setTerrainFetch,
  TERRAIN_ZOOM,
  terrainProfile,
  terrainProfiles,
  terrainTilesAround,
  terrariumElevations,
  worldPixel,
} from '../../src/providers/elevation';
import { destination } from '../../src/lib/geo';
import type { LatLon } from '../../src/types';
import { encodePng, TERRARIUM_URL, terrariumTile } from '../fakes/terrarium';

const DENVER = { lat: 39.7392, lon: -104.9903 };

/** Serves tiles built from `elevationAt`, counting requests per tile. */
function serveTerrain(elevationAt: (p: LatLon) => number, opts: { fail?: (url: string) => Response | 'throw' | null } = {}) {
  const requests: string[] = [];
  setTerrainFetch(async (url) => {
    requests.push(url);
    const failure = opts.fail?.(url);
    if (failure === 'throw') throw new TypeError('Failed to fetch');
    if (failure) return failure;
    const [, z, x, y] = url.match(TERRARIUM_URL)!.map(Number);
    return new Response((await terrariumTile(z, x, y, elevationAt)) as Uint8Array<ArrayBuffer>);
  });
  return requests;
}

afterEach(() => {
  setTerrainFetch(null);
  resetTerrainCache();
});

describe('PNG decoder', () => {
  it('decodes RGB and RGBA images through every row filter and several data chunks', async () => {
    for (const channels of [3, 4] as const) {
      const w = 37;
      const h = 23;
      const pixels = new Uint8Array(w * h * channels).map((_, i) => (i * 7919 + (i >> 5) * 31) % 256);
      const png = await encodePng(w, h, channels, pixels, 100);
      const out = await decodePng(png);
      expect(out).toMatchObject({ width: w, height: h, channels });
      expect(out.data).toEqual(pixels);
    }
  });

  it('refuses what it cannot read', async () => {
    await expect(decodePng(new TextEncoder().encode('<html>Not found</html>'))).rejects.toThrow('Not a PNG');
    const png = await encodePng(4, 4, 3, new Uint8Array(48));
    const grey = png.slice();
    grey[25] = 0; // colour type: greyscale
    await expect(decodePng(grey)).rejects.toThrow('Unsupported PNG');
    await expect(decodePng(png.slice(0, 40))).rejects.toThrow(/Incomplete|Truncated|PNG/);
  });

  it('reads Terrarium elevations', async () => {
    // (R × 256 + G + B / 256) − 32768
    const px = new Uint8Array([128, 0, 0, 134, 69, 128, 127, 156, 0]);
    const e = terrariumElevations({ width: 3, height: 1, channels: 3, data: px });
    expect([...e]).toEqual([0, 1605.5, -100]);
  });
});

describe('terrain tiles', () => {
  // A gentle slope: 1,000 m at Denver, rising 1 m per 100 m north and 0.5 m per 100 m east.
  const slope = (p: LatLon) => 1000 + (p.lat - DENVER.lat) * 1113 + (p.lon - DENVER.lon) * 428;

  it('interpolates between pixels, across tile edges', async () => {
    const requests = serveTerrain(slope);
    const pts = [DENVER, destination(DENVER, 0, 5000), destination(DENVER, 90, 5000), destination(DENVER, 225, 30_000)];
    // A point on the corner of four tiles needs all four.
    const size = 256 * 2 ** TERRAIN_ZOOM;
    const w = worldPixel(DENVER);
    const tx = Math.round(w.x / 256) * 256;
    const ty = Math.round(w.y / 256) * 256;
    const corner = {
      lon: (tx / size) * 360 - 180,
      lat: (Math.atan(Math.sinh(Math.PI * (1 - (2 * ty) / size))) * 180) / Math.PI,
    };
    const got = await elevations([...pts, corner]);
    [...pts, corner].forEach((p, i) => expect(got[i]).toBeCloseTo(slope(p), 0));
    expect(new Set(requests).size).toBe(requests.length);
    expect(requests.length).toBeGreaterThanOrEqual(4);
  });

  it('downloads each tile once, for concurrent and later requests', async () => {
    const requests = serveTerrain(() => 1600);
    const a = destination(DENVER, 45, 2000);
    const [x, y] = await Promise.all([elevations([DENVER, a]), elevations([a, DENVER])]);
    expect(x).toEqual([1600, 1600]);
    expect(y).toEqual([1600, 1600]);
    const first = requests.length;
    expect(await elevations([DENVER])).toEqual([1600]);
    expect(requests.length).toBe(first);
  });

  it('treats seas as sea level', async () => {
    serveTerrain((p) => (p.lon > DENVER.lon ? -40 : 12));
    const [west, east] = await elevations([destination(DENVER, 270, 3000), destination(DENVER, 90, 3000)]);
    expect(west).toBeCloseTo(12, 1);
    expect(east).toBe(0);
  });

  it('gives up on an aborted search but keeps the tiles it was downloading', async () => {
    const requests = serveTerrain(() => 1600);
    const ac = new AbortController();
    const pending = elevations([DENVER], ac.signal);
    ac.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    const before = requests.length;
    expect(await elevations([DENVER])).toEqual([1600]);
    expect(requests.length).toBe(before);
  });

  it('reports unreachable or missing tiles, and tries again next time', async () => {
    let mode: 'throw' | 'forbidden' | 'ok' = 'throw';
    serveTerrain(() => 1600, {
      fail: () => (mode === 'throw' ? 'throw' : mode === 'forbidden' ? new Response('', { status: 403 }) : null),
    });
    await expect(elevations([DENVER])).rejects.toThrow('Could not reach the terrain tiles.');
    mode = 'forbidden';
    await expect(elevations([DENVER])).rejects.toThrow('Terrain tile unavailable (HTTP 403).');
    mode = 'ok';
    expect(await elevations([DENVER])).toEqual([1600]);
  });

  it('profiles a path with its distances', async () => {
    serveTerrain(slope);
    const b = destination(DENVER, 0, 6000);
    const prof = await terrainProfile(DENVER, b);
    expect(prof).toHaveLength(80);
    expect(prof[0].distM).toBe(0);
    expect(prof.at(-1)!.distM).toBeCloseTo(6000, -1);
    expect(prof.at(-1)!.elevM - prof[0].elevM).toBeCloseTo(60, 0);
  });

  it('profiles the paths it can when some terrain is missing, as at the edge of what a phone holds', async () => {
    const east = destination(DENVER, 90, 40_000);
    const near = destination(DENVER, 270, 1000);
    // Nothing past 20 km east of Denver.
    const edge = worldPixel(destination(DENVER, 90, 20_000)).x / 256;
    let missing = true;
    serveTerrain(() => 1600, { fail: (url) => (missing && Number(url.match(TERRARIUM_URL)![2]) > edge ? 'throw' : null) });
    const [a, b] = await terrainProfiles(DENVER, [near, east]);
    expect(a!.every((s) => s.elevM === 1600)).toBe(true);
    expect(b).toBeNull();
    // Alone, a path that cannot be profiled is an error; and it is tried again next time.
    await expect(terrainProfiles(DENVER, [east])).rejects.toThrow('Could not reach the terrain tiles.');
    await expect(terrainProfile(DENVER, east)).rejects.toThrow('Could not reach the terrain tiles.');
    missing = false;
    expect(await terrainProfile(DENVER, east)).toHaveLength(100);
  });

  it('lists the tiles around an area, for saving it', () => {
    const tiles = terrainTilesAround(DENVER, 50_000);
    const w = worldPixel(DENVER);
    expect(tiles).toContainEqual({ x: Math.floor(w.x / 256), y: Math.floor(w.y / 256) });
    // Zoom-11 tiles are about 15 km across at Denver's latitude: 100 km needs 7 to 9 a side.
    expect(tiles.length).toBeGreaterThanOrEqual(49);
    expect(tiles.length).toBeLessThanOrEqual(81);
  });
});
