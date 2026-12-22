/**
 * Saved offline areas. The app keeps every tower and mast by itself (nationwide.ts), and
 * the terrain of places already viewed (viewed-terrain.ts); saving an area adds the
 * terrain around a point ahead of time. Until all the towers are on the device, or where
 * the site has no packs of them, an area holds its own towers and masts as well, so that
 * it works with no signal either way.
 *
 * The files are kept on the device (Cache Storage in a browser, IndexedDB in the apps:
 * offline-store.ts), where the app finds them when the network cannot answer. Each area
 * remembers the files it saved: an update fetches the newest versions and drops those no
 * longer needed, and deleting an area keeps the files another area still uses.
 */
import type { LatLon, OfflineUpdates } from '../types';
import { dailyManifestUrl, dailyTiles, dailyTileUrl, fetchDailyManifest, type DailySourceOptions } from '../providers/daily';
import { fetchMastManifest, mastManifestUrl, mastsCover, mastTilesAround, mastTileUrl, type MastSourceOptions } from '../providers/osm';
import { terrainTilesAround, terrainTileUrl } from '../providers/terrain-tiles';
import { cellsKept, mastsKept } from './nationwide';
import { OFFLINE_CACHE, offlineStore, type Store, type StoreCache } from './offline-store';
import { VIEWED_CACHE } from './viewed-terrain';

export { OFFLINE_CACHE } from './offline-store';
export const AREA_RADII_KM = [12, 25, 50, 100];
const AREAS_KEY = 'cim:v1:offline-areas';
const DAY_MS = 24 * 60 * 60 * 1000;
const CONCURRENCY = 4;

// Rough sizes, for the estimate before saving.
const BYTES_PER_CELL = 50; // a gzipped CSV row
const BYTES_PER_MAST = 110; // a JSON element
const BYTES_PER_TERRAIN_TILE = 100_000; // a land tile; sea tiles are tiny

export type FileKind = 'manifest' | 'cells' | 'masts' | 'terrain';

export interface PlannedFile {
  url: string;
  kind: FileKind;
  estimate: number;
}

export interface AreaData {
  version: string;
  /** When the files were built or downloaded (ISO time). */
  date: string;
  tiles: number;
  /** Cells or masts in the tiles. */
  count: number;
}

export interface AreaPlan {
  center: LatLon;
  radiusKm: number;
  label: string;
  /** The area's own daily cell files: null when the device keeps them all, or the site has none. */
  cells: AreaData | null;
  /** The area's own weekly masts: null when the device keeps them all, or the site has none here. */
  masts: AreaData | null;
  terrainTiles: number;
  files: PlannedFile[];
  /** Bytes, roughly. */
  estimate: number;
}

export interface SavedArea extends Omit<AreaPlan, 'files' | 'estimate'> {
  id: string;
  /** When the area was saved or last updated (ISO time). */
  savedAt: string;
  /** The files kept for it. */
  urls: string[];
  bytes: number;
  /** Files that could not be downloaded; the next update tries them again. */
  missing: number;
}

export type UpdatePolicy = OfflineUpdates;

export interface OfflineEnv {
  caches: Store;
  storage: Pick<Storage, 'getItem' | 'setItem'>;
  fetchImpl: typeof fetch;
  daily?: DailySourceOptions;
  masts?: MastSourceOptions;
  /** Whether the device keeps every cell, and every mast, so that areas need not. */
  kept(): { cells: boolean; masts: boolean };
  now(): Date;
}

/** True when this device can keep saved areas. */
export const offlineSupported = () => offlineStore() !== null;

const noStore: Store = { open: () => Promise.reject(new Error('This device cannot keep saved areas.')) };

function defaultEnv(): OfflineEnv {
  return {
    caches: offlineStore() ?? noStore,
    storage: localStorage,
    fetchImpl: (...a) => fetch(...a),
    kept: () => ({ cells: cellsKept(), masts: mastsKept() }),
    now: () => new Date(),
  };
}

// ---- the list of areas ------------------------------------------------------------------

export function listAreas(env: Pick<OfflineEnv, 'storage'> = defaultEnv()): SavedArea[] {
  try {
    const v = JSON.parse(env.storage.getItem(AREAS_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((a) => a && typeof a.id === 'string' && Array.isArray(a.urls)) : [];
  } catch {
    return [];
  }
}

const listeners = new Set<() => void>();

/** Calls `f` whenever the list of saved areas changes; returns the way to stop. */
export function onAreasChanged(f: () => void): () => void {
  listeners.add(f);
  return () => listeners.delete(f);
}

function writeAreas(env: OfflineEnv, areas: SavedArea[]): void {
  env.storage.setItem(AREAS_KEY, JSON.stringify(areas));
  listeners.forEach((f) => f());
}

/** Offline work runs one task at a time, so a clean-up never meets a save half done. */
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task);
  queue = run.catch(() => {});
  return run;
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const newId = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`);

// ---- planning ---------------------------------------------------------------------------

/**
 * The files an area needs. Its own towers and masts, if it needs any, come from the site's
 * manifests: fetched afresh with `force`.
 */
export async function planArea(center: LatLon, radiusKm: number, label: string, env: OfflineEnv = defaultEnv(), force = false): Promise<AreaPlan> {
  const radiusM = radiusKm * 1000;
  const files: PlannedFile[] = [];
  const kept = env.kept();

  const dailyOpts = { ...env.daily, fetchImpl: env.fetchImpl };
  let cells: AreaData | null = null;
  let daily = null;
  try {
    if (!kept.cells) daily = await fetchDailyManifest({ ...dailyOpts, force });
  } catch (e) {
    // A site with no daily files is fine; no connection is not.
    if ((e as { kind?: string }).kind === 'network') throw new Error('Could not reach this site to save the area. Check your connection.');
  }
  if (daily) {
    const tiles = dailyTiles(daily, center, radiusM);
    files.push({ url: dailyManifestUrl(dailyOpts), kind: 'manifest', estimate: 16 * Object.keys(daily.tiles).length });
    for (const t of tiles) files.push({ url: dailyTileUrl(daily, t, dailyOpts), kind: 'cells', estimate: t.count * BYTES_PER_CELL });
    cells = { version: daily.version, date: daily.generated, tiles: tiles.length, count: sum(tiles.map((t) => t.count)) };
  }

  const mastOpts = { ...env.masts, fetchImpl: env.fetchImpl };
  let masts: AreaData | null = null;
  const mm = kept.masts ? null : await fetchMastManifest({ ...mastOpts, force });
  if (mm && mastsCover(mm, center)) {
    const keys = mastTilesAround(mm, center, radiusM);
    files.push({ url: mastManifestUrl(mastOpts), kind: 'manifest', estimate: 14 * Object.keys(mm.tiles).length });
    for (const k of keys) files.push({ url: mastTileUrl(mm, k, mastOpts), kind: 'masts', estimate: mm.tiles[k] * BYTES_PER_MAST });
    masts = { version: mm.version, date: mm.updated ?? mm.downloaded ?? '', tiles: keys.length, count: sum(keys.map((k) => mm.tiles[k])) };
  }

  const terrain = terrainTilesAround(center, radiusM);
  for (const t of terrain) files.push({ url: terrainTileUrl(t.x, t.y), kind: 'terrain', estimate: BYTES_PER_TERRAIN_TILE });

  return { center, radiusKm, label, cells, masts, terrainTiles: terrain.length, files, estimate: sum(files.map((f) => f.estimate)) };
}

// ---- saving -----------------------------------------------------------------------------

export interface SaveProgress {
  done: number;
  total: number;
  bytes: number;
}

export interface SaveOptions {
  env?: OfflineEnv;
  signal?: AbortSignal;
  onProgress?(p: SaveProgress): void;
  /** The area being updated. */
  id?: string;
}

const aborted = (e: unknown) => (e as Error)?.name === 'AbortError';

/** Bytes kept for one file; 0 for a tile that no longer exists; null when it could not be downloaded. */
async function keepFile(cache: StoreCache, viewed: StoreCache, f: PlannedFile, env: OfflineEnv, signal?: AbortSignal): Promise<number | null> {
  if (f.kind !== 'manifest') {
    // Tiles never change under the same URL: one saved for another area will do.
    const have = await cache.match(f.url, { ignoreVary: true });
    if (have) return (await have.blob()).size;
  }
  if (f.kind === 'terrain') {
    // So will one kept because the place was viewed; here it stays for as long as the area does.
    const have = await viewed.match(f.url, { ignoreVary: true });
    if (have) {
      const size = (await have.clone().blob()).size;
      await cache.put(f.url, have);
      return size;
    }
  }
  let res: Response;
  try {
    res = await env.fetchImpl(f.url, f.kind === 'manifest' ? { signal, cache: 'no-cache' } : { signal });
  } catch (e) {
    if (aborted(e)) throw e;
    return null;
  }
  if (res.status === 404 && f.kind !== 'manifest') return 0;
  if (!res.ok) return null;
  const size = (await res.clone().blob()).size;
  await cache.put(f.url, res);
  return size;
}

/** Downloads a planned area (or the update of one, with `id`) and adds it to the list. */
export function saveArea(plan: AreaPlan, opts: SaveOptions = {}): Promise<SavedArea> {
  return serial(async () => {
    const env = opts.env ?? defaultEnv();
    const cache = await env.caches.open(OFFLINE_CACHE);
    const viewed = await env.caches.open(VIEWED_CACHE);
    const total = plan.files.length;
    const urls: string[] = [];
    let done = 0;
    let bytes = 0;
    let missing = 0;
    let next = 0;
    const worker = async () => {
      while (next < total) {
        const f = plan.files[next++];
        if (opts.signal?.aborted) throw new DOMException('Saving stopped.', 'AbortError');
        const size = await keepFile(cache, viewed, f, env, opts.signal);
        if (size === null) missing++;
        else if (size > 0) {
          bytes += size;
          urls.push(f.url);
        }
        done++;
        opts.onProgress?.({ done, total, bytes });
      }
    };
    // Every worker stops before the clean-up, so none adds a file after it.
    const ends = await Promise.allSettled(Array.from({ length: Math.min(CONCURRENCY, total) }, worker));
    const failed = ends.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (failed) {
      await prune(env); // drop what this save added and no area uses
      throw failed.reason;
    }
    const { files: _files, estimate: _estimate, ...rest } = plan;
    const area: SavedArea = { ...rest, id: opts.id ?? newId(), savedAt: env.now().toISOString(), urls: urls.sort(), bytes, missing };
    const areas = listAreas(env);
    const at = areas.findIndex((a) => a.id === area.id);
    if (at >= 0) areas[at] = area;
    else areas.push(area);
    writeAreas(env, areas);
    await prune(env); // an update leaves the old versions behind
    return area;
  });
}

/** Deletes the cached files no saved area uses. */
async function prune(env: OfflineEnv): Promise<void> {
  const used = new Set(listAreas(env).flatMap((a) => a.urls));
  const cache = await env.caches.open(OFFLINE_CACHE);
  for (const { url } of await cache.keys()) if (!used.has(url)) await cache.delete(url);
}

export function deleteArea(id: string, env: OfflineEnv = defaultEnv()): Promise<void> {
  return serial(async () => {
    writeAreas(
      env,
      listAreas(env).filter((a) => a.id !== id),
    );
    await prune(env);
  });
}

/** Saves an area again with the newest files. */
export async function updateArea(area: SavedArea, opts: Omit<SaveOptions, 'id'> & { force?: boolean } = {}): Promise<SavedArea> {
  const env = opts.env ?? defaultEnv();
  const plan = await planArea(area.center, area.radiusKm, area.label, env, opts.force ?? true);
  return saveArea(plan, { ...opts, env, id: area.id });
}

// ---- keeping areas up to date -----------------------------------------------------------

const age = (from: string | undefined, to: string | undefined) => (from && to ? Date.parse(to) - Date.parse(from) : Infinity);

/**
 * Saved areas to update, by the policy. One with files missing is always due, and so is one
 * still holding towers of its own once the device keeps them all: the update drops those.
 * Where areas do hold their own, "daily" takes every new build of the daily files, "weekly"
 * one a week old or more, and new masts count once their newest download is a week newer.
 */
export async function areasDue(policy: UpdatePolicy, env: OfflineEnv = defaultEnv()): Promise<SavedArea[]> {
  const areas = listAreas(env);
  if (policy === 'manual' || !areas.length) return [];
  const minAge = policy === 'daily' ? 1 : 6.5 * DAY_MS;
  const kept = env.kept();
  const daily = kept.cells ? null : await fetchDailyManifest({ ...env.daily, fetchImpl: env.fetchImpl, force: true }).catch(() => null);
  const masts = kept.masts ? null : await fetchMastManifest({ ...env.masts, fetchImpl: env.fetchImpl, force: true });
  return areas.filter((a) => {
    if (a.missing > 0 || (kept.cells && a.cells) || (kept.masts && a.masts)) return true;
    if (daily && a.cells?.version !== daily.version && age(a.cells?.date, daily.generated) >= minAge) return true;
    if (masts && mastsCover(masts, a.center) && a.masts?.version !== masts.version && age(a.masts?.date, masts.updated ?? masts.downloaded) >= 6.5 * DAY_MS) return true;
    return false;
  });
}

/** Updates the areas due, one at a time; `onUpdated` hears of each. Quietly skips failures. */
export async function updateDueAreas(policy: UpdatePolicy, onUpdated: (a: SavedArea) => void = () => {}, env: OfflineEnv = defaultEnv()): Promise<number> {
  let n = 0;
  for (const a of await areasDue(policy, env)) {
    try {
      onUpdated(await updateArea(a, { env, force: false }));
      n++;
    } catch {
      // Lost the connection, most likely: the next check tries again.
    }
  }
  return n;
}

/** How long ago the area's data was built, in whole days. */
export const daysOld = (iso: string | undefined, now = new Date()) => (iso ? Math.max(0, Math.floor((now.getTime() - Date.parse(iso)) / DAY_MS)) : null);
