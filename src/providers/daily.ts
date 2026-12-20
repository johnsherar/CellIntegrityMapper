/**
 * Daily files: this site's GitHub workflow downloads OpenCelliD's country exports once a
 * day and cuts them into 0.25° map tiles (scripts/build-ocid-tiles.mjs), published with
 * the app under `ocid/`. A search fetches the tiles around it from the same site, so it
 * needs no API key and has no request limits. Data © OpenCelliD, CC BY-SA 4.0.
 *
 * When `accept` is given, a search can widen: it tries each radius in turn and stops at
 * the first whose towers `accept` approves (e.g. some pass the filters).
 */
import type { LatLon, LoadResult, Tech, Tower } from '../types';
import { distanceM } from '../lib/geo';
import { groupMeasuredCells, type MeasuredCell } from '../lib/towers';
import { dataFetch } from '../lib/data-fetch';
import { dataSiteBase } from '../lib/platform';

export interface DailyManifest {
  format: number;
  /** Changes with every build; used to keep cached tiles from mixing builds. */
  version: string;
  /** When the tiles were built (ISO time). */
  generated: string;
  /** Area the files cover, e.g. "United States". */
  label?: string;
  tileDeg: number;
  columns: string[];
  cells: number;
  mccs?: number[];
  files: { name: string; rows: number; kept: number; downloaded?: string }[];
  /** Cells per tile, keyed "row/col" with row = floor(lat / tileDeg), col = floor(lon / tileDeg). */
  tiles: Record<string, number>;
}

/** What the app knows about the daily files on this site. */
export interface DailyStatus {
  state: 'checking' | 'ready' | 'missing' | 'error';
  manifest?: DailyManifest;
}

/** Search radii offered for the daily files, km. */
export const DAILY_RADII_KM = [2, 3, 5, 8, 12, 25, 50, 100];
/** Radii a search widens through when nothing matches, km. */
export const WIDEN_STEPS_KM = [12, 25, 50, 100];

/**
 * Radii a search tries in turn, km: `startKm`, then, when widening, each wider step up to
 * the first that covers `capKm` (the distance filter, 0 for none): beyond it, every
 * tower would be filtered out anyway.
 */
export function searchRadiiKm(startKm: number, widen: boolean, capKm = 0): number[] {
  const cap = capKm > 0 ? capKm : Infinity;
  const steps = WIDEN_STEPS_KM.filter((k, i, a) => k > startKm && Math.max(startKm, i ? a[i - 1] : 0) < cap);
  return [startKm, ...(widen ? steps : [])];
}
/** Most cells one search loads; tiles nearest the centre come first. */
export const MAX_CELLS = 200_000;
/** Parsed tiles kept in memory, counted in cells. */
const CACHE_CELLS = 300_000;
const CONCURRENCY = 4;
const MANIFEST_TTL_MS = 30 * 60 * 1000;

export const NOT_SET_UP =
  'This site has no daily files yet. They appear once its GitHub repository has an OPENCELLID_KEY secret and the deploy workflow has run (see the README). Until then, use the OpenCelliD API source.';

export class DailyDataError extends Error {
  constructor(
    message: string,
    public kind: 'missing' | 'network' | 'invalid',
  ) {
    super(message);
  }
}

export interface DailySourceOptions {
  /** URL of the folder holding manifest.json; defaults to `ocid/` beside the page (the website, in the apps). */
  base?: string;
  fetchImpl?: typeof fetch;
}

const baseUrl = (o: DailySourceOptions) => o.base ?? new URL('ocid/', dataSiteBase()).href;
// By default, saved offline areas answer when the network cannot (src/lib/data-fetch.ts).
const doFetch = (o: DailySourceOptions): typeof fetch => o.fetchImpl ?? dataFetch;

/** URL of the daily files' manifest. */
export const dailyManifestUrl = (opts: DailySourceOptions = {}) => `${baseUrl(opts)}manifest.json`;
/** URL of one tile of the daily files, in the manifest's build. */
export const dailyTileUrl = (m: DailyManifest, t: { row: number; col: number }, opts: DailySourceOptions = {}) =>
  `${baseUrl(opts)}t/${t.row}/${t.col}.csv.gz?v=${encodeURIComponent(m.version)}`;

// ---- manifest ---------------------------------------------------------------------------

let manifestCache: { base: string; at: number; promise: Promise<DailyManifest> } | null = null;

/** The manifest of the daily files; cached for half an hour. Throws DailyDataError. */
export function fetchDailyManifest(opts: DailySourceOptions & { force?: boolean } = {}): Promise<DailyManifest> {
  const base = baseUrl(opts);
  if (!opts.force && manifestCache?.base === base && Date.now() - manifestCache.at < MANIFEST_TTL_MS) return manifestCache.promise;
  const promise = (async () => {
    let res: Response;
    try {
      res = await doFetch(opts)(dailyManifestUrl(opts), { cache: 'no-cache' });
    } catch {
      throw new DailyDataError('Could not reach the daily files. Check your connection.', 'network');
    }
    if (res.status === 404) throw new DailyDataError(NOT_SET_UP, 'missing');
    if (!res.ok) throw new DailyDataError(`Could not load the daily files (HTTP ${res.status}).`, 'network');
    let m: DailyManifest;
    try {
      m = (await res.json()) as DailyManifest;
    } catch {
      // A missing file can come back as the site's HTML page.
      throw new DailyDataError(NOT_SET_UP, 'missing');
    }
    if (m?.format !== 1 || !m.tiles || !(m.tileDeg > 0) || !m.version) {
      throw new DailyDataError('The daily files have a format this version of the app cannot read. Reload the page.', 'invalid');
    }
    return m;
  })();
  manifestCache = { base, at: Date.now(), promise };
  promise.catch(() => {
    if (manifestCache?.promise === promise) manifestCache = null;
  });
  return promise;
}

/** Forgets the cached manifest and tiles (tests, and "Reload here" after a long session). */
export function resetDailyCache(): void {
  manifestCache = null;
  tileCache.clear();
  cachedCells = 0;
}

// ---- tiles ------------------------------------------------------------------------------

export interface DailyTile {
  row: number;
  col: number;
  key: string;
  /** Cells in the tile, from the manifest. */
  count: number;
  /** Distance from the centre to the tile's nearest point, metres. */
  dist: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

/** Tiles with data that touch the circle of `radiusM` around `center`, nearest first. */
export function dailyTiles(m: DailyManifest, center: LatLon, radiusM: number): DailyTile[] {
  const d = m.tileDeg;
  const dLat = radiusM / 111_320;
  const edgeLat = Math.min(89.9, Math.abs(center.lat) + dLat);
  const dLon = Math.min(180, radiusM / (111_320 * Math.cos((edgeLat * Math.PI) / 180)));
  const r0 = Math.floor((center.lat - dLat) / d);
  const r1 = Math.floor((center.lat + dLat) / d);
  const c0 = Math.floor((center.lon - dLon) / d);
  const c1 = Math.floor((center.lon + dLon) / d);
  const out: DailyTile[] = [];
  for (let row = r0; row <= r1; row++) {
    for (let col = c0; col <= c1; col++) {
      const key = `${row}/${col}`;
      const count = m.tiles[key];
      if (!count) continue;
      const nearest = { lat: clamp(center.lat, row * d, (row + 1) * d), lon: clamp(center.lon, col * d, (col + 1) * d) };
      const dist = distanceM(center, nearest);
      if (dist <= radiusM) out.push({ row, col, key, count, dist });
    }
  }
  return out.sort((a, b) => a.dist - b.dist);
}

const TECH: Record<string, Tech | undefined> = { GSM: 'GSM', UMTS: 'UMTS', CDMA: 'CDMA', LTE: 'LTE', NR: 'NR' };

/** Parses one tile (CSV with a header row; see scripts/build-ocid-tiles.mjs). */
export function parseTileCsv(text: string): MeasuredCell[] {
  const lines = text.split('\n');
  const header = (lines[0] ?? '').trim().split(',');
  const at = (name: string) => header.indexOf(name);
  const [iRadio, iMcc, iNet, iArea, iCell, iUnit, iLon, iLat, iRange, iSamples, iUpdated] = [
    'radio', 'mcc', 'net', 'area', 'cell', 'unit', 'lon', 'lat', 'range', 'samples', 'updated',
  ].map(at);
  if ([iRadio, iMcc, iNet, iCell, iLon, iLat].some((i) => i < 0)) {
    throw new DailyDataError('A daily tile has an unexpected format. Reload the page.', 'invalid');
  }
  const out: MeasuredCell[] = [];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const f = line.split(',');
    const tech = TECH[f[iRadio]];
    if (!tech) continue;
    const lat = Number(f[iLat]);
    const lon = Number(f[iLon]);
    const cid = Number(f[iCell]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(cid)) continue;
    const opt = (j: number): number | undefined => {
      const v = j >= 0 ? f[j] : '';
      if (!v) return undefined;
      const n = Number(v);
      return Number.isFinite(n) ? n : undefined;
    };
    const unit = opt(iUnit);
    const range = opt(iRange);
    out.push({
      tech,
      lat,
      lon,
      mcc: Number(f[iMcc]),
      mnc: Number(f[iNet]),
      area: opt(iArea) || undefined,
      cid,
      pci: unit !== undefined && unit > 0 ? unit : undefined,
      rangeM: range !== undefined && range > 0 ? range : undefined,
      samples: opt(iSamples) || undefined,
      updated: iUpdated >= 0 && f[iUpdated] ? f[iUpdated] : undefined,
    });
  }
  return out;
}

const isGzip = (b: Uint8Array) => b.length > 2 && b[0] === 0x1f && b[1] === 0x8b;

async function gunzipText(bytes: Uint8Array): Promise<string> {
  const stream = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).text();
}

/** Parsed tiles, most recently used last. */
const tileCache = new Map<string, MeasuredCell[]>();
let cachedCells = 0;

function remember(key: string, cells: MeasuredCell[]): void {
  tileCache.set(key, cells);
  cachedCells += cells.length;
  for (const [k, v] of tileCache) {
    if (cachedCells <= CACHE_CELLS || k === key) break;
    tileCache.delete(k);
    cachedCells -= v.length;
  }
}

async function fetchTile(m: DailyManifest, t: DailyTile, opts: DailySourceOptions, signal?: AbortSignal): Promise<MeasuredCell[]> {
  const base = baseUrl(opts);
  const cacheKey = `${base}${m.version}:${t.key}`;
  const hit = tileCache.get(cacheKey);
  if (hit) {
    tileCache.delete(cacheKey);
    tileCache.set(cacheKey, hit);
    return hit;
  }
  let res: Response;
  try {
    res = await doFetch(opts)(dailyTileUrl(m, t, opts), { signal });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    throw new DailyDataError('Could not download the daily files. Check your connection.', 'network');
  }
  if (res.status === 404) return []; // a newer build dropped it: nothing there now
  if (!res.ok) throw new DailyDataError(`Could not download the daily files (HTTP ${res.status}).`, 'network');
  const bytes = new Uint8Array(await res.arrayBuffer());
  // Served as raw gzip; a server that already unpacked it sends plain text.
  const text = isGzip(bytes) ? await gunzipText(bytes) : new TextDecoder().decode(bytes);
  const cells = parseTileCsv(text);
  remember(cacheKey, cells);
  return cells;
}

/** Cells of `tiles`, fetched `CONCURRENCY` at a time; `onTile` reports each one done. */
async function fetchTiles(
  m: DailyManifest,
  tiles: DailyTile[],
  opts: DailySourceOptions,
  signal: AbortSignal | undefined,
  onTile: () => void,
): Promise<MeasuredCell[]> {
  const out: MeasuredCell[][] = new Array(tiles.length);
  let next = 0;
  const worker = async () => {
    while (next < tiles.length) {
      const i = next++;
      out[i] = await fetchTile(m, tiles[i], opts, signal);
      onTile();
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, tiles.length) }, worker));
  return out.flat();
}

// ---- loading ----------------------------------------------------------------------------

export interface DailyProgress {
  /** Tiles still to download for the radius being searched. */
  tiles: number;
  of: number;
  radiusM: number;
}

export interface DailyOptions extends DailySourceOptions {
  /** Radii to try in turn, metres; the search stops at the first whose towers `accept` approves. */
  radiiM: number[];
  accept?: (towers: Tower[]) => boolean;
  signal?: AbortSignal;
  /** Called while tiles download (not for tiles already in memory). */
  onProgress?: (p: DailyProgress) => void;
}

export interface DailyResult extends LoadResult {
  manifest: DailyManifest;
  /** Radius searched in the end, metres. */
  radiusM: number;
}

/** When the data was downloaded from OpenCelliD (the newest file), else when it was built. */
export function dataDate(m: DailyManifest): string {
  const times = m.files.map((f) => f.downloaded ?? '').filter(Boolean).sort();
  return times.at(-1) ?? m.generated;
}

const km = (m: number) => `${Math.round(m / 100) / 10} km`;
const count = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
const fmtDate = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
};

export async function loadDaily(center: LatLon, opts: DailyOptions): Promise<DailyResult> {
  const manifest = await fetchDailyManifest(opts);
  const radii = opts.radiiM.length ? opts.radiiM : [12_000];
  const notes: string[] = [];
  let towers: Tower[] = [];
  let cellsInRange = 0;
  let radiusM = radii[0];
  let partial = false;
  let matched = true;

  for (let i = 0; i < radii.length; i++) {
    const r = radii[i];
    const tiles = dailyTiles(manifest, center, r);
    let total = 0;
    const take: DailyTile[] = [];
    for (const t of tiles) {
      if (take.length && total + t.count > MAX_CELLS) break;
      take.push(t);
      total += t.count;
    }
    if (take.length < tiles.length) {
      if (i > 0) {
        // Widening this far would load too much; keep the last radius.
        const all = tiles.reduce((a, t) => a + t.count, 0);
        notes.push(
          `Stopped widening at ${km(radiusM)}: ${km(r)} would load ${all.toLocaleString()} cells. Choose ${km(r)} as the search radius to load them anyway.`,
        );
        break;
      }
      partial = true;
    }
    const pending = take.filter((t) => !tileCache.has(`${baseUrl(opts)}${manifest.version}:${t.key}`)).length;
    let done = 0;
    if (pending) opts.onProgress?.({ tiles: 0, of: pending, radiusM: r });
    const cells = await fetchTiles(manifest, take, opts, opts.signal, () => {
      if (pending && done < pending) opts.onProgress?.({ tiles: ++done, of: pending, radiusM: r });
    });
    if (opts.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    // Keep cells a little past the edge so a tower on it keeps all its sectors.
    const near = cells.filter((c) => distanceM(center, c) <= r + 1000);
    towers = groupMeasuredCells(near, 'opencellid').filter((t) => distanceM(center, t) <= r);
    cellsInRange = near.length;
    radiusM = r;
    matched = !opts.accept || opts.accept(towers);
    if (matched || partial) break;
  }

  const widest = Math.max(radiusM, WIDEN_STEPS_KM[WIDEN_STEPS_KM.length - 1] * 1000);
  if (dailyTiles(manifest, center, widest).length === 0) {
    notes.push(
      `There is no daily data within ${km(widest)} of here: the files cover ${manifest.label || 'only the countries downloaded'}. Elsewhere, use the OpenCelliD API source.`,
    );
    return { towers, notes, manifest, radiusM };
  }
  if (radiusM > radii[0]) {
    notes.unshift(
      matched
        ? `No towers matched your filters within ${km(radii[0])}, so the search widened to ${km(radiusM)}.`
        : `No towers match your filters within ${km(radiusM)}.`,
    );
  } else if (!matched && opts.accept) {
    notes.unshift(`No towers match your filters within ${km(radiusM)}.`);
  }
  if (partial) {
    notes.push(
      `This area has more than ${MAX_CELLS.toLocaleString()} cells, so only the part nearest the centre was loaded. Choose a smaller radius to see everything in range.`,
    );
  }
  notes.push(
    `Daily OpenCelliD files from ${fmtDate(dataDate(manifest))}: ${count(cellsInRange, 'cell')} → ${count(towers.length, 'tower')} within ${km(radiusM)}.${towers.length ? ' Tower positions are estimated from crowd-sourced measurements.' : ''}`,
  );
  return { towers, notes, manifest, radiusM };
}
