/**
 * OpenCelliD (https://opencellid.org) — the largest open database of cell positions,
 * licensed CC BY-SA 4.0. Its `getInArea` endpoint returns at most 50 cells per request for
 * a box of at most 4 km², and a free key allows 1,000 requests a day. To stay within
 * that, the search area is cut into tiles on a fixed global grid (so results cache well
 * across searches), pages are fetched nearest-first under a per-search budget, and every
 * page is cached in localStorage for a week.
 */
import type { LatLon, LoadResult, Tech } from '../types';
import { distanceM } from '../lib/geo';
import { groupMeasuredCells, type MeasuredCell } from '../lib/towers';

const API = 'https://opencellid.org/cell/getInArea';
const PAGE = 50;
/** Tile height in degrees; ~1.9 km, giving tiles of ~3.6 km² (limit is 4 km²). */
const TILE_DEG = 0.017;
const CACHE_PREFIX = 'ocid:v1:';
const CACHE_TTL_MS = 7 * 24 * 3600 * 1000;
const CONCURRENCY = 3;

export class OpenCellIdError extends Error {
  constructor(
    message: string,
    public code?: number,
  ) {
    super(message);
  }
}

interface Tile {
  row: number;
  col: number;
  south: number;
  north: number;
  west: number;
  east: number;
  dist: number;
}

function lonStepForRow(row: number): number {
  const lat = (row + 0.5) * TILE_DEG;
  return TILE_DEG / Math.max(0.05, Math.cos((lat * Math.PI) / 180));
}

/** Global-grid tiles that intersect the circle of `radiusM` around `center`, nearest first. */
export function tilesForCircle(center: LatLon, radiusM: number): Tile[] {
  const dLat = radiusM / 111_320;
  const r0 = Math.floor((center.lat - dLat) / TILE_DEG);
  const r1 = Math.floor((center.lat + dLat) / TILE_DEG);
  const tiles: Tile[] = [];
  for (let row = r0; row <= r1; row++) {
    const step = lonStepForRow(row);
    const dLon = radiusM / (111_320 * Math.max(0.05, Math.cos((center.lat * Math.PI) / 180)));
    const c0 = Math.floor((center.lon - dLon) / step);
    const c1 = Math.floor((center.lon + dLon) / step);
    for (let col = c0; col <= c1; col++) {
      const t = {
        row,
        col,
        south: row * TILE_DEG,
        north: (row + 1) * TILE_DEG,
        west: col * step,
        east: (col + 1) * step,
      };
      // Closest point of the tile to the centre.
      const nearest = {
        lat: Math.min(Math.max(center.lat, t.south), t.north),
        lon: Math.min(Math.max(center.lon, t.west), t.east),
      };
      const dist = distanceM(center, nearest);
      if (dist <= radiusM) tiles.push({ ...t, dist });
    }
  }
  return tiles.sort((a, b) => a.dist - b.dist);
}

interface Page {
  t: number;
  cells: MeasuredCell[];
}

function cacheGet(key: string): Page | null {
  try {
    const raw = localStorage.getItem(CACHE_PREFIX + key);
    if (!raw) return null;
    const page = JSON.parse(raw) as Page;
    if (Date.now() - page.t > CACHE_TTL_MS) return null;
    return page;
  } catch {
    return null;
  }
}

function cachePut(key: string, cells: MeasuredCell[]): void {
  const value = JSON.stringify({ t: Date.now(), cells } satisfies Page);
  try {
    localStorage.setItem(CACHE_PREFIX + key, value);
  } catch {
    // Storage full: drop the oldest half of our cache and try once more.
    try {
      const entries: [string, number][] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k?.startsWith(CACHE_PREFIX)) {
          const t = Number(JSON.parse(localStorage.getItem(k) ?? '{}').t ?? 0);
          entries.push([k, t]);
        }
      }
      entries.sort((a, b) => a[1] - b[1]);
      entries.slice(0, Math.ceil(entries.length / 2)).forEach(([k]) => localStorage.removeItem(k));
      localStorage.setItem(CACHE_PREFIX + key, value);
    } catch {
      /* give up silently: caching is an optimisation */
    }
  }
}

export function clearOpenCellIdCache(): number {
  const keys: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k?.startsWith(CACHE_PREFIX)) keys.push(k);
  }
  keys.forEach((k) => localStorage.removeItem(k));
  return keys.length;
}

const RADIO: Record<string, Tech | undefined> = {
  GSM: 'GSM',
  UMTS: 'UMTS',
  LTE: 'LTE',
  NR: 'NR',
  CDMA: 'CDMA',
};

interface ApiCell {
  lat: number;
  lon: number;
  mcc: number;
  mnc: number;
  lac?: number;
  tac?: number;
  cellid: number;
  averageSignalStrength?: number;
  range?: number;
  samples?: number;
  radio?: string;
  unit?: number;
}

/** Converts one API record; returns null for radios we do not map (e.g. NB-IoT). */
export function fromApiCell(c: ApiCell): MeasuredCell | null {
  const tech = RADIO[String(c.radio ?? '').toUpperCase()];
  if (!tech || !Number.isFinite(c.lat) || !Number.isFinite(c.lon) || !Number.isFinite(c.cellid)) return null;
  return {
    tech,
    lat: Number(c.lat),
    lon: Number(c.lon),
    mcc: Number(c.mcc),
    mnc: Number(c.mnc),
    area: Number(c.lac || c.tac || 0) || undefined,
    cid: Number(c.cellid),
    rangeM: c.range ? Number(c.range) : undefined,
    samples: c.samples ? Number(c.samples) : undefined,
    avgSignalDbm: c.averageSignalStrength ? Number(c.averageSignalStrength) : undefined,
    pci: c.unit !== undefined && Number(c.unit) > 0 ? Number(c.unit) : undefined,
  };
}

async function fetchPage(tile: Tile, offset: number, key: string, signal?: AbortSignal): Promise<MeasuredCell[]> {
  const bbox = [tile.south, tile.west, tile.north, tile.east].map((v) => v.toFixed(6)).join(',');
  const url = `${API}?key=${encodeURIComponent(key)}&BBOX=${bbox}&format=json&limit=${PAGE}&offset=${offset}`;
  let res: Response;
  try {
    res = await fetch(url, { signal });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    throw new OpenCellIdError('Could not reach opencellid.org. Check your connection.');
  }
  let body: { cells?: ApiCell[]; error?: string; code?: number };
  try {
    body = await res.json();
  } catch {
    throw new OpenCellIdError(`Unexpected response from OpenCelliD (HTTP ${res.status}).`);
  }
  if (body.error) {
    if (body.code === 1) return []; // "Cell not found" = empty area
    if (body.code === 2) throw new OpenCellIdError('OpenCelliD did not recognise the API key.', 2);
    if (body.code === 7) throw new OpenCellIdError('Daily OpenCelliD request limit reached for this key.', 7);
    throw new OpenCellIdError(`OpenCelliD error: ${body.error}`, body.code);
  }
  return (body.cells ?? []).map(fromApiCell).filter((c): c is MeasuredCell => c !== null);
}

export interface OpenCellIdProgress {
  requests: number;
  cached: number;
  cells: number;
}

export async function loadOpenCellId(
  center: LatLon,
  radiusM: number,
  key: string,
  budget: number,
  onProgress?: (p: OpenCellIdProgress) => void,
  signal?: AbortSignal,
): Promise<LoadResult> {
  if (!key.trim()) throw new OpenCellIdError('Add your free OpenCelliD API key in Data source settings.');
  const tiles = tilesForCircle(center, radiusM);
  const queue: { tile: Tile; offset: number }[] = tiles.map((tile) => ({ tile, offset: 0 }));
  const all: MeasuredCell[] = [];
  const progress: OpenCellIdProgress = { requests: 0, cached: 0, cells: 0 };
  const notes: string[] = [];
  let stopped: OpenCellIdError | null = null;
  let budgetHit = false;

  const take = async (): Promise<void> => {
    while (queue.length && !stopped) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const job = queue.shift()!;
      const cacheKey = `${job.tile.row}:${job.tile.col}:${job.offset}`;
      let cells: MeasuredCell[];
      const hit = cacheGet(cacheKey);
      if (hit) {
        cells = hit.cells;
        progress.cached++;
      } else {
        if (progress.requests >= budget) {
          budgetHit = true;
          continue;
        }
        progress.requests++;
        try {
          cells = await fetchPage(job.tile, job.offset, key, signal);
        } catch (e) {
          if (e instanceof OpenCellIdError) {
            stopped = e;
            return;
          }
          throw e;
        }
        cachePut(cacheKey, cells);
      }
      all.push(...cells);
      progress.cells = all.length;
      onProgress?.({ ...progress });
      // A full page means there may be more cells in this tile.
      if (cells.length >= PAGE) queue.push({ tile: job.tile, offset: job.offset + PAGE });
    }
  };

  await Promise.all(Array.from({ length: CONCURRENCY }, take));

  if (stopped) {
    const err = stopped as OpenCellIdError;
    // A bad key with nothing loaded is fatal; otherwise keep what we have.
    if (all.length === 0) throw err;
    notes.push(`${err.message} Showing partial results.`);
  }
  if (budgetHit) {
    notes.push(
      `Partial results: reached the limit of ${budget} OpenCelliD requests for one search. Reduce the radius or raise the limit in Data source settings.`,
    );
  }
  const inRange = all.filter((c) => distanceM(center, c) <= radiusM * 1.15);
  notes.push(
    `OpenCelliD: ${inRange.length} cells from ${tiles.length} tiles (${progress.requests} requests, ${progress.cached} cached pages). Tower positions are estimated from crowd-sourced measurements.`,
  );
  return { towers: groupMeasuredCells(inRange, 'opencellid'), notes };
}
