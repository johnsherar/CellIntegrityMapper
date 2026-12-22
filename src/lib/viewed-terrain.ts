/**
 * Keeps the terrain of places already viewed on this device. The terrain of the whole
 * country is some 4 GB, too much to keep like the towers (nationwide.ts), so every tile a
 * search uses stays here instead, and the rest of the tiles around it follow once the
 * search is done: the place then has its hills with no signal, from a few kilometres
 * further on too. Past MAX_VIEWED_BYTES the tiles unused for longest go. Saved areas keep
 * their own (offline.ts), and those are never dropped.
 */
import type { LatLon } from '../types';
import { TERRAIN_TILES, terrainTilesAround, terrainTileUrl } from '../providers/terrain-tiles';
import { OFFLINE_CACHE, offlineStore, type Store, type StoreCache } from './offline-store';

export const VIEWED_CACHE = 'cim-terrain-v1';
/** Room for the surroundings of a hundred places or so, at about 100 KB a tile. */
export const MAX_VIEWED_BYTES = 200_000_000;
const INDEX_KEY = 'cim:v1:viewed-terrain';
const DAY_MS = 24 * 60 * 60 * 1000;

/** By tile ("11/426/777"): its size, and the day it was last used, counted from 1970. */
type Index = Record<string, [bytes: number, day: number]>;

export interface ViewedTerrainEnv {
  store: Store;
  storage: Pick<Storage, 'getItem' | 'setItem'>;
  fetchImpl: typeof fetch;
  now(): number;
  maxBytes: number;
}

function defaultEnv(): ViewedTerrainEnv | null {
  const store = offlineStore();
  if (!store || typeof localStorage === 'undefined') return null;
  return { store, storage: localStorage, fetchImpl: (...a) => fetch(...a), now: Date.now, maxBytes: MAX_VIEWED_BYTES };
}

const keyOf = (url: string) => url.slice(TERRAIN_TILES.length + 1).replace(/\.png$/, '');
const urlOf = (key: string) => `${TERRAIN_TILES}/${key}.png`;
const today = (env: ViewedTerrainEnv) => Math.floor(env.now() / DAY_MS);

const listeners = new Set<() => void>();

/** Calls `f` when tiles are added or dropped; returns the way to stop. */
export function onViewedTerrainChanged(f: () => void): () => void {
  listeners.add(f);
  return () => listeners.delete(f);
}

// The list is read afresh for every change, as another of the app's tabs may have written it.
function readIndex(env: Pick<ViewedTerrainEnv, 'storage'>): Index {
  try {
    const v = JSON.parse(env.storage.getItem(INDEX_KEY) ?? '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

function writeIndex(env: ViewedTerrainEnv, index: Index): void {
  env.storage.setItem(INDEX_KEY, JSON.stringify(index));
  listeners.forEach((f) => f());
}

const totalBytes = (index: Index) => Object.values(index).reduce((n, [bytes]) => n + bytes, 0);

/** Notes that a tile was used today. */
function touch(key: string, bytes: number, env: ViewedTerrainEnv): void {
  const index = readIndex(env);
  if (index[key]?.[1] === today(env)) return;
  index[key] = [bytes, today(env)];
  writeIndex(env, index);
}

/** Drops the tiles unused for longest until at most `target` bytes are left. */
async function shrink(cache: StoreCache, target: number, env: ViewedTerrainEnv): Promise<void> {
  const index = readIndex(env);
  let total = totalBytes(index);
  const gone: string[] = [];
  for (const [key, [bytes]] of Object.entries(index).sort((a, b) => a[1][1] - b[1][1])) {
    if (total <= target) break;
    delete index[key];
    total -= bytes;
    gone.push(key);
  }
  if (!gone.length) return;
  writeIndex(env, index);
  for (const key of gone) await cache.delete(urlOf(key));
}

async function keep(cache: StoreCache, url: string, res: Response, env: ViewedTerrainEnv): Promise<void> {
  const body = await res.arrayBuffer();
  try {
    await cache.put(url, new Response(body, { headers: { 'content-type': res.headers.get('content-type') ?? 'image/png' } }));
  } catch (e) {
    // The device is full: give some of the room back rather than hold on to all of it.
    if ((e as Error)?.name === 'QuotaExceededError') await shrink(cache, totalBytes(readIndex(env)) / 2, env);
    return;
  }
  touch(keyOf(url), body.byteLength, env);
  if (totalBytes(readIndex(env)) > env.maxBytes) await shrink(cache, env.maxBytes * 0.9, env);
}

/** One terrain tile: from this device if it is here, else from the network, and then kept. */
export async function viewedTerrainFetch(url: string, env: ViewedTerrainEnv | null = defaultEnv()): Promise<Response> {
  if (!env) return fetch(url);
  const cache = await env.store.open(VIEWED_CACHE).catch(() => null);
  const kept = await cache?.match(url).catch(() => undefined);
  if (kept) {
    const known = readIndex(env)[keyOf(url)]?.[0];
    touch(keyOf(url), known ?? (await kept.clone().blob()).size, env);
    return kept;
  }
  const saved = await env.store
    .open(OFFLINE_CACHE)
    .then((c) => c.match(url))
    .catch(() => undefined);
  if (saved) return saved;
  const res = await env.fetchImpl(url);
  // Whoever asked need not wait until it is stored.
  if (res.ok && cache) keep(cache, url, res.clone(), env).catch(() => {});
  return res;
}

/**
 * Fetches the terrain around a place that is not on this device yet, one tile at a time,
 * and marks the rest as used. Stops quietly when the connection fails. Returns how many
 * tiles it fetched.
 */
export async function keepSurroundings(center: LatLon, radiusM: number, signal?: AbortSignal, env: ViewedTerrainEnv | null = defaultEnv()): Promise<number> {
  if (!env) return 0;
  const cache = await env.store.open(VIEWED_CACHE);
  const area = await env.store.open(OFFLINE_CACHE);
  let n = 0;
  for (const t of terrainTilesAround(center, radiusM)) {
    if (signal?.aborted) break;
    const url = terrainTileUrl(t.x, t.y);
    const known = readIndex(env)[keyOf(url)];
    if (known) {
      touch(keyOf(url), known[0], env);
      continue;
    }
    if (await area.match(url)) continue;
    let res: Response;
    try {
      res = await env.fetchImpl(url, { signal, priority: 'low' });
    } catch {
      break;
    }
    if (!res.ok) continue;
    await keep(cache, url, res, env);
    n++;
  }
  return n;
}

/** How much terrain is kept for viewed places. */
export function viewedTerrain(env: Pick<ViewedTerrainEnv, 'storage'> | null = defaultEnv()): { tiles: number; bytes: number } {
  const index = env ? readIndex(env) : {};
  return { tiles: Object.keys(index).length, bytes: totalBytes(index) };
}

/** Removes the terrain kept for viewed places. */
export async function clearViewedTerrain(env: ViewedTerrainEnv | null = defaultEnv()): Promise<void> {
  if (!env) return;
  const cache = await env.store.open(VIEWED_CACHE);
  writeIndex(env, {});
  for (const { url } of await cache.keys()) await cache.delete(url);
}
