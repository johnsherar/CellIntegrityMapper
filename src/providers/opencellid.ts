/**
 * OpenCelliD (https://opencellid.org) — the largest open database of cell positions,
 * licensed CC BY-SA 4.0. Its `getInArea` endpoint returns at most 50 cells per request for
 * a box of at most 4 km², and a free key gets 1,000 requests a day. To make them count:
 *
 * - The search area is cut into squares on a fixed global grid (so results cache well
 *   across searches), fetched nearest first under a per-search request budget.
 * - A download filter asks the API only for the wanted technologies (`radio`) and
 *   networks (`mcc` + `mnc`, one code per request). Each square first gets one request
 *   per technology; that is all a quiet square needs. Busy squares then get one series
 *   of requests per network code of the chosen carriers seen in the area.
 * - Every page is cached in localStorage for a week, and a square downloaded in full
 *   answers any narrower filter without new requests.
 */
import type { CarrierRef, Generation, LatLon, LoadResult, Tech } from '../types';
import { distanceM } from '../lib/geo';
import { measuredCarrier } from '../lib/operators';
import { GENERATION_LABEL } from '../lib/bands';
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

/** What to download; `null` means everything. */
export interface DownloadFilter {
  generations: Generation[] | null;
  carriers: CarrierRef[] | null;
}

const RADIOS_FOR: Record<Generation, Tech[]> = {
  '2G': ['GSM'],
  '3G': ['UMTS', 'CDMA'],
  '4G': ['LTE'],
  '5G': ['NR'],
};

/**
 * Main network code of large carriers. Busy squares are queried per network code, and
 * these are always included in case a square's first page happened not to show them.
 */
const MAIN_NETWORKS: Record<string, [number, number][]> = {
  verizon: [[311, 480]],
  att: [[310, 410]],
  tmobile: [[310, 260]],
  firstnetatt: [[313, 100]],
};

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

// ---- requests and cache -------------------------------------------------------------

/** One series of requests: optionally limited to one radio and/or one network code. */
interface Stream {
  radio?: Tech;
  mcc?: number;
  mnc?: number;
}

interface PageData {
  cells: MeasuredCell[];
  /** The API returned a full page, so the series may hold more cells. */
  full: boolean;
}

interface StoredPage {
  t: number;
  cells: MeasuredCell[];
  full?: boolean;
}

function streamTag(s: Stream): string {
  const parts: string[] = [];
  if (s.radio) parts.push(s.radio);
  if (s.mcc !== undefined) parts.push(`${s.mcc}-${s.mnc}`);
  return parts.join('/');
}

/** Cache key of one page; unrestricted pages keep the original key format. */
function pageKey(tile: Tile, s: Stream, offset: number): string {
  const tag = streamTag(s);
  return `${tile.row}:${tile.col}:${tag ? `${tag}:` : ''}${offset}`;
}

const inStream = (c: MeasuredCell, s: Stream) =>
  (!s.radio || c.tech === s.radio) && (s.mcc === undefined || (c.mcc === s.mcc && c.mnc === s.mnc));

function cacheGet(key: string): PageData | null {
  try {
    const raw = localStorage.getItem(CACHE_PREFIX + key);
    if (!raw) return null;
    const page = JSON.parse(raw) as StoredPage;
    if (Date.now() - page.t > CACHE_TTL_MS) return null;
    // Pages cached before `full` was stored: judge by the cells kept.
    return { cells: page.cells, full: page.full ?? page.cells.length >= PAGE };
  } catch {
    return null;
  }
}

function cachePut(key: string, page: PageData): void {
  const value = JSON.stringify({ t: Date.now(), cells: page.cells, full: page.full } satisfies StoredPage);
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

/** Every cell of series `s` in `tile` if all its pages are cached, else null. */
function cachedStream(tile: Tile, s: Stream): MeasuredCell[] | null {
  const out: MeasuredCell[] = [];
  for (let offset = 0; offset < 200 * PAGE; offset += PAGE) {
    const page = cacheGet(pageKey(tile, s, offset));
    if (!page) return null;
    out.push(...page.cells);
    if (!page.full) return out;
  }
  return null;
}

/** Series `s` answered from a complete cached download of a wider series, if there is one. */
function fromWiderCache(tile: Tile, s: Stream): MeasuredCell[] | null {
  const wider: Stream[] = [];
  if (s.radio || s.mcc !== undefined) wider.push({});
  if (s.radio && s.mcc !== undefined) wider.push({ radio: s.radio }, { mcc: s.mcc, mnc: s.mnc });
  for (const w of wider) {
    const cells = cachedStream(tile, w);
    if (cells) return cells.filter((c) => inStream(c, s));
  }
  return null;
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

async function fetchPage(tile: Tile, s: Stream, offset: number, key: string, signal?: AbortSignal): Promise<PageData> {
  const bbox = [tile.south, tile.west, tile.north, tile.east].map((v) => v.toFixed(6)).join(',');
  let url = `${API}?key=${encodeURIComponent(key)}&BBOX=${bbox}&format=json&limit=${PAGE}&offset=${offset}`;
  if (s.radio) url += `&radio=${s.radio}`;
  if (s.mcc !== undefined) url += `&mcc=${s.mcc}&mnc=${s.mnc}`;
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
    if (body.code === 1) return { cells: [], full: false }; // "Cell not found" = empty area
    if (body.code === 2) throw new OpenCellIdError('OpenCelliD did not recognise the API key.', 2);
    if (body.code === 7) throw new OpenCellIdError('Daily OpenCelliD request limit reached for this key.', 7);
    throw new OpenCellIdError(`OpenCelliD error: ${body.error}`, body.code);
  }
  const raw = body.cells ?? [];
  // `full` counts what the API sent, including radios we skip (NB-IoT), so paging goes on.
  return { cells: raw.map(fromApiCell).filter((c): c is MeasuredCell => c !== null), full: raw.length >= PAGE };
}

// ---- loading -----------------------------------------------------------------------------

export interface OpenCellIdProgress {
  requests: number;
  cached: number;
  /** Cells matching the download filter so far. */
  cells: number;
}

export interface OpenCellIdOptions {
  filter?: DownloadFilter;
  onProgress?: (p: OpenCellIdProgress) => void;
  signal?: AbortSignal;
}

interface Job {
  tile: Tile;
  stream: Stream;
  offset: number;
  /** First page of a technology in a square whose networks are filtered: busy squares go on per network. */
  probe: boolean;
}

/** Runs jobs `limit` at a time; jobs may add more jobs to the queue. */
function runQueue(queue: Job[], run: (job: Job) => Promise<void>, halted: () => boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    let active = 0;
    let failed = false;
    const pump = () => {
      if (failed) return;
      while (active < CONCURRENCY && queue.length && !halted()) {
        const job = queue.shift()!;
        active++;
        run(job).then(
          () => {
            active--;
            pump();
          },
          (e) => {
            failed = true;
            reject(e);
          },
        );
      }
      if (active === 0 && (!queue.length || halted())) resolve();
    };
    pump();
  });
}

const cellId = (c: MeasuredCell) => `${c.tech}:${c.mcc}:${c.mnc}:${c.area ?? ''}:${c.cid}`;

/** Network codes to query for the chosen carriers: their main codes plus any seen in the area. */
function networkCodes(carriers: Set<string>, seen: Iterable<MeasuredCell>): [number, number][] {
  const codes = new Map<string, [number, number]>();
  for (const k of carriers) for (const p of MAIN_NETWORKS[k] ?? []) codes.set(p.join('-'), p);
  for (const c of seen) {
    if (c.tech !== 'CDMA' && carriers.has(measuredCarrier(c.tech, c.mcc, c.mnc).carrierKey)) codes.set(`${c.mcc}-${c.mnc}`, [c.mcc, c.mnc]);
  }
  return [...codes.values()];
}

function describeFilter(f: DownloadFilter): string {
  const parts: string[] = [];
  if (f.generations) parts.push(f.generations.map((g) => GENERATION_LABEL[g]).join(', '));
  if (f.carriers) parts.push(f.carriers.map((c) => c.label).join(', '));
  return parts.length ? ` (${parts.join(' · ')})` : '';
}

export async function loadOpenCellId(
  center: LatLon,
  radiusM: number,
  key: string,
  budget: number,
  opts: OpenCellIdOptions = {},
): Promise<LoadResult> {
  if (!key.trim()) throw new OpenCellIdError('Add your free OpenCelliD API key in Data source settings.');
  const { onProgress, signal } = opts;
  const filter: DownloadFilter = {
    generations: opts.filter?.generations?.length && opts.filter.generations.length < 4 ? opts.filter.generations : null,
    carriers: opts.filter?.carriers?.length ? opts.filter.carriers : null,
  };
  const carriers = filter.carriers ? new Set(filter.carriers.map((c) => c.key)) : null;
  // CDMA records hold a system ID where other radios hold the network code, so their
  // carrier is unknown: skip them when only some networks are wanted.
  const skipsCdma = !!carriers && (!filter.generations || filter.generations.includes('3G'));
  const radios = filter.generations ? filter.generations.flatMap((g) => RADIOS_FOR[g]).filter((r) => !(carriers && r === 'CDMA')) : null;
  const notes: string[] = [];
  if (radios && radios.length === 0) {
    return { towers: [], notes: ['CDMA cells cannot be matched to a network, so there is nothing to download. Add another technology or choose All networks.'] };
  }
  const wanted = (c: MeasuredCell) =>
    (!radios || radios.includes(c.tech)) &&
    (!carriers || (c.tech !== 'CDMA' && carriers.has(measuredCarrier(c.tech, c.mcc, c.mnc).carrierKey)));

  const tiles = tilesForCircle(center, radiusM);
  const seen = new Map<string, MeasuredCell>();
  const kept: MeasuredCell[] = [];
  const progress: OpenCellIdProgress = { requests: 0, cached: 0, cells: 0 };
  const unfinished = new Set<Tile>();
  /** Busy squares (first page full) and the series to continue per network there. */
  const busy = new Map<Tile, Stream[]>();
  let stopped: OpenCellIdError | null = null;
  let budgetHit = false;

  const take = (cells: MeasuredCell[]) => {
    for (const c of cells) {
      const id = cellId(c);
      if (seen.has(id)) continue;
      seen.set(id, c);
      if (wanted(c)) kept.push(c);
    }
    progress.cells = kept.length;
    onProgress?.({ ...progress });
  };

  const makeRun =
    (queue: Job[]) =>
    async (job: Job): Promise<void> => {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      if (job.offset === 0) {
        const done = fromWiderCache(job.tile, job.stream);
        if (done) {
          progress.cached++;
          take(done);
          return;
        }
      }
      const pk = pageKey(job.tile, job.stream, job.offset);
      let page = cacheGet(pk);
      if (page) progress.cached++;
      else {
        if (progress.requests >= budget) {
          budgetHit = true;
          unfinished.add(job.tile);
          return;
        }
        progress.requests++;
        try {
          page = await fetchPage(job.tile, job.stream, job.offset, key, signal);
        } catch (e) {
          if (e instanceof OpenCellIdError) {
            stopped ??= e;
            unfinished.add(job.tile);
            return;
          }
          throw e;
        }
        cachePut(pk, page);
      }
      take(page.cells);
      if (!page.full) return;
      if (job.probe) busy.set(job.tile, [...(busy.get(job.tile) ?? []), job.stream]);
      else queue.push({ ...job, offset: job.offset + PAGE });
    };

  const halted = () => stopped !== null;
  const finish = async (queue: Job[]) => {
    await runQueue(queue, makeRun(queue), halted);
    for (const job of queue) unfinished.add(job.tile); // left over after an error
  };

  // Round 1: every square, one series per technology (or one for everything). With all
  // networks wanted these are paged to the end; otherwise only their first page is read.
  const base: Stream[] = radios ? radios.map((radio) => ({ radio })) : [{}];
  await finish(tiles.flatMap((tile) => base.map((stream) => ({ tile, stream, offset: 0, probe: !!carriers }))));

  // Round 2: busy squares, one series per network code of the chosen carriers.
  if (carriers && busy.size && !stopped) {
    const codes = networkCodes(carriers, seen.values());
    if (!codes.length) notes.push('None of the chosen networks showed up in this area, so busy map squares were not searched further.');
    const queue: Job[] = [];
    for (const tile of tiles) {
      for (const s of busy.get(tile) ?? []) {
        for (const [mcc, mnc] of codes) queue.push({ tile, stream: { ...s, mcc, mnc }, offset: 0, probe: false });
      }
    }
    await finish(queue);
  }

  if (stopped) {
    const err = stopped as OpenCellIdError;
    // A bad key with nothing loaded is fatal; otherwise keep what we have.
    if (seen.size === 0) throw err;
    notes.push(`${err.message} Showing partial results.`);
  }
  if (budgetHit) {
    notes.push(
      `Partial results: stopped at your limit of ${budget} requests per search, with ${unfinished.size} of ${tiles.length} map squares not fully downloaded. Raise “Max requests per search” to finish them; fetched pages stay cached for 7 days, so the next search carries on where this one stopped.`,
    );
  }
  if (skipsCdma) notes.push('CDMA cells are skipped when you choose networks: OpenCelliD files them under a system ID, not a network code.');

  const inRange = kept.filter((c) => distanceM(center, c) <= radiusM * 1.15);
  notes.push(
    `OpenCelliD: ${inRange.length} cells${describeFilter(filter)} from ${tiles.length} map squares (${progress.requests} requests, ${progress.cached} from cache). Tower positions are estimated from crowd-sourced measurements.`,
  );

  const counts = new Map<string, { ref: CarrierRef; n: number }>();
  for (const c of seen.values()) {
    if (c.tech === 'CDMA') continue;
    const { carrier, carrierKey } = measuredCarrier(c.tech, c.mcc, c.mnc);
    const e = counts.get(carrierKey) ?? { ref: { key: carrierKey, label: carrier }, n: 0 };
    e.n++;
    counts.set(carrierKey, e);
  }
  const nearbyCarriers = [...counts.values()].sort((a, b) => b.n - a.n).map((e) => e.ref);

  return { towers: groupMeasuredCells(inRange, 'opencellid'), notes, nearbyCarriers };
}
