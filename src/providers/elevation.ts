/**
 * Terrain elevation from Terrain Tiles on AWS (Mapzen's open terrain dataset): 256-pixel
 * "Terrarium" PNG tiles at zoom 11, about 60 m per pixel in the US, resampled there from
 * the USGS's 10 m 3DEP model (SRTM and others elsewhere). It is a bare-earth model: hills
 * and ridges are in it, buildings and trees are not. Seas count as sea level, as radio
 * waves see the surface rather than the seabed. The tiles need no key and have no
 * request quota, and they never change, so those used stay on the device
 * (src/lib/viewed-terrain.ts).
 */
import type { LatLon } from '../types';
import { distanceM, interpolate } from '../lib/geo';
import { decodePng, type Png } from '../lib/png';
import { viewedTerrainFetch } from '../lib/viewed-terrain';
import { TERRAIN_TILE_SIZE as SIZE, TERRAIN_ZOOM, terrainTileUrl, worldPixel } from './terrain-tiles';

export { TERRAIN_TILES, TERRAIN_ZOOM, terrainTilesAround, terrainTileUrl, worldPixel } from './terrain-tiles';
const CONCURRENCY = 6;
/** Decoded tiles kept in memory (256 KB each). */
const MAX_TILES = 64;

type TileFetch = (url: string) => Promise<Response>;
// Tiles already on the device answer first.
let fetchTile: TileFetch = (url) => viewedTerrainFetch(url);

/** Replaces how tiles are fetched (tests fake it); null restores the default. */
export function setTerrainFetch(f: TileFetch | null): void {
  fetchTile = f ?? ((url) => viewedTerrainFetch(url));
}

// Tiles loaded or loading, by "x/y", least recently used first.
const tiles = new Map<string, Promise<Float32Array>>();

export function resetTerrainCache(): void {
  tiles.clear();
}

/** Metres for each pixel of a Terrarium tile: (R × 256 + G + B / 256) − 32768. */
export function terrariumElevations(png: Png): Float32Array {
  const n = png.width * png.height;
  const out = new Float32Array(n);
  const d = png.data;
  for (let i = 0, j = 0; i < n; i++, j += png.channels) out[i] = d[j] * 256 + d[j + 1] + d[j + 2] / 256 - 32768;
  return out;
}

function loadTile(key: string): Promise<Float32Array> {
  const hit = tiles.get(key);
  if (hit) {
    tiles.delete(key); // move to the most recently used end
    tiles.set(key, hit);
    return hit;
  }
  const [x, y] = key.split('/').map(Number);
  const promise = (async () => {
    let res: Response;
    try {
      res = await fetchTile(terrainTileUrl(x, y));
    } catch {
      throw new Error('Could not reach the terrain tiles.');
    }
    if (!res.ok) throw new Error(`Terrain tile unavailable (HTTP ${res.status}).`);
    return terrariumElevations(await decodePng(await res.arrayBuffer()));
  })();
  tiles.set(key, promise);
  promise.catch(() => tiles.get(key) === promise && tiles.delete(key));
  while (tiles.size > MAX_TILES) tiles.delete(tiles.keys().next().value!);
  return promise;
}

/** `p`, rejected as soon as `signal` aborts. Tile downloads carry on and are cached. */
function abortable<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return p;
  if (signal.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
    p.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

/** The tiles that could be loaded, and why the first of the others could not. */
async function loadTiles(keys: string[], signal?: AbortSignal): Promise<{ loaded: Map<string, Float32Array>; error: Error | null }> {
  const loaded = new Map<string, Float32Array>();
  let error: Error | null = null;
  let next = 0;
  const worker = async () => {
    while (next < keys.length) {
      const k = keys[next++];
      try {
        loaded.set(k, await abortable(loadTile(k), signal));
      } catch (e) {
        if (signal?.aborted) throw e;
        error ??= e as Error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, keys.length) }, worker));
  return { loaded, error };
}

const CORNERS = [
  [0, 0],
  [1, 0],
  [0, 1],
  [1, 1],
] as const;

/** Elevations (m) for any number of points; rejects if any of them could not be loaded. */
export async function elevations(points: LatLon[], signal?: AbortSignal): Promise<number[]> {
  const { elev, error } = await sample(points, signal);
  if (error) throw error;
  return elev;
}

/** Elevations interpolated between the four nearest pixels, or NaN where a tile could not be loaded. */
async function sample(points: LatLon[], signal?: AbortSignal): Promise<{ elev: number[]; error: Error | null }> {
  const world = SIZE * 2 ** TERRAIN_ZOOM;
  // Pixel centres sit at +0.5; each point blends the four around it, which can lie in
  // up to four tiles.
  const spots = points.map((p) => {
    const w = worldPixel(p);
    const fx = w.x - 0.5;
    const fy = w.y - 0.5;
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    return { x0, y0, tx: fx - x0, ty: fy - y0 };
  });
  const pixel = (px: number, py: number) => {
    const x = ((px % world) + world) % world;
    const y = Math.max(0, Math.min(world - 1, py));
    return { key: `${Math.floor(x / SIZE)}/${Math.floor(y / SIZE)}`, i: (y % SIZE) * SIZE + (x % SIZE) };
  };
  const keys = new Set<string>();
  for (const s of spots) for (const [dx, dy] of CORNERS) keys.add(pixel(s.x0 + dx, s.y0 + dy).key);
  const { loaded, error } = await loadTiles([...keys], signal);
  const at = (px: number, py: number) => {
    const { key, i } = pixel(px, py);
    const tile = loaded.get(key);
    return tile ? Math.max(0, tile[i]) : NaN;
  };
  const elev = spots.map(({ x0, y0, tx, ty }) => {
    const top = at(x0, y0) * (1 - tx) + at(x0 + 1, y0) * tx;
    const bottom = at(x0, y0 + 1) * (1 - tx) + at(x0 + 1, y0 + 1) * tx;
    return top * (1 - ty) + bottom * ty;
  });
  return { elev, error };
}

export interface ProfileSample extends LatLon {
  distM: number;
  elevM: number;
}

/** Samples for a terrain profile of a given length: about one per 75 m (the tiles are ~60 m), 24–100. */
export function profileSampleCount(distM: number): number {
  return Math.min(100, Math.max(24, Math.round(distM / 75)));
}

function samplePoints(a: LatLon, b: LatLon, n: number): LatLon[] {
  return Array.from({ length: n }, (_, i) => interpolate(a, b, i / (n - 1)));
}

/** Terrain profile along the great circle from `a` to `b`, `n` samples including both ends. */
export async function terrainProfile(a: LatLon, b: LatLon, n = profileSampleCount(distanceM(a, b)), signal?: AbortSignal): Promise<ProfileSample[]> {
  return (await terrainProfiles(a, [b], signal, n))[0]!; // a single path that fails rejects
}

/**
 * Profiles from `a` to each of `targets`, sharing the tiles they cross. `n` fixes the
 * sample count; by default it follows each path's length. A path is null when some of its
 * terrain could not be loaded, as happens with no signal at the edge of what this device
 * holds; when none could be, it rejects.
 */
export async function terrainProfiles(a: LatLon, targets: LatLon[], signal?: AbortSignal, n?: number): Promise<(ProfileSample[] | null)[]> {
  const paths = targets.map((b) => {
    const total = distanceM(a, b);
    const count = n ?? profileSampleCount(total);
    return { total, count, pts: samplePoints(a, b, count) };
  });
  const { elev, error } = await sample(
    paths.flatMap((p) => p.pts),
    signal,
  );
  let offset = 0;
  const profiles = paths.map(({ total, count, pts }) => {
    const out = pts.map((p, i) => ({ ...p, distM: (total * i) / (count - 1), elevM: elev[offset + i] }));
    offset += count;
    return out.some((p) => Number.isNaN(p.elevM)) ? null : out;
  });
  if (error && profiles.every((p) => p === null)) throw error;
  return profiles;
}
