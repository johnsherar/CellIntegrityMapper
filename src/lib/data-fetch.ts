/**
 * Fetches the app's data files as the service worker does on the web (src/service-worker.js):
 * tiles of saved areas from the device first, the daily and mast manifests from the network
 * first, and the saved copies whenever the network fails. The apps have no service worker,
 * so this is what serves saved areas there; in a browser the worker usually answers first,
 * and this changes nothing.
 *
 * - Daily cell tiles, mast tiles and terrain tiles: the saved copy of that very file (they
 *   never change), else the network, else any saved version of the tile.
 * - The manifests: the network, if it answers within a few seconds, else the saved copy.
 * - Anything else goes straight to the network.
 */
import { TERRAIN_TILES } from '../providers/terrain-tiles';
import { OFFLINE_CACHE, offlineStore, type Store, type StoreCache } from './offline-store';
import { dataSiteBase } from './platform';

export const MANIFEST_TIMEOUT_MS = 6000;

export type DataKind = 'tile' | 'manifest' | null;

/** What a request is to the saved areas: a tile, a manifest, or neither. */
export function dataKind(url: string, method: string, base: string): DataKind {
  if (method.toUpperCase() !== 'GET') return null;
  if (url.startsWith(`${TERRAIN_TILES}/`)) return 'tile';
  if (!url.startsWith(base)) return null;
  const path = url.slice(base.length).split('?')[0];
  if (path === 'ocid/manifest.json' || path === 'osm/manifest.json') return 'manifest';
  if (path.startsWith('ocid/t/') || path.startsWith('osm/t/')) return 'tile';
  return null;
}

export interface DataFetchEnv {
  fetch: typeof fetch;
  store: () => Store | null;
  base: () => string;
  timeoutMs: number;
}

const defaultEnv = (): DataFetchEnv => ({ fetch: (...a) => fetch(...a), store: offlineStore, base: () => dataSiteBase(), timeoutMs: MANIFEST_TIMEOUT_MS });

const isAbort = (err: unknown) => (err as Error)?.name === 'AbortError';

/** The network's answer, or a rejection after `ms`. */
function within<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('The site took too long to answer.')), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

/** A fetch that falls back on saved areas; see the top of this file. */
export function savedCopyFetch(envOverrides: Partial<DataFetchEnv> = {}): typeof fetch {
  return async (input, init) => {
    const env = { ...defaultEnv(), ...envOverrides };
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = init?.method ?? (typeof input === 'object' && 'method' in input ? input.method : 'GET');
    const kind = dataKind(url, method, env.base());
    const store = kind && env.store();
    if (!kind || !store) return env.fetch(input, init);
    const saved = async (): Promise<StoreCache | null> => store.open(OFFLINE_CACHE).catch(() => null);

    if (kind === 'tile') {
      const same = await (await saved())?.match(url).catch(() => undefined);
      if (same) return same;
      try {
        return await env.fetch(input, init);
      } catch (err) {
        if (isAbort(err)) throw err;
        // Offline, with another day's version of the tile: better than none.
        const older = await (await saved())?.match(url, { ignoreSearch: true }).catch(() => undefined);
        if (older) return older;
        throw err;
      }
    }

    try {
      return await within(env.fetch(input, init), env.timeoutMs);
    } catch (err) {
      if (isAbort(err)) throw err;
      const copy = await (await saved())?.match(url, { ignoreSearch: true }).catch(() => undefined);
      if (copy) return copy;
      throw err;
    }
  };
}

/** The app's fetch for daily, mast and terrain files. */
export const dataFetch: typeof fetch = savedCopyFetch();
