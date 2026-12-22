import 'fake-indexeddb/auto'; // IDBKeyRange and the other globals a browser has
import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { idbStore, OFFLINE_CACHE, type Store } from '../../src/lib/offline-store';
import { clearViewedTerrain, keepSurroundings, onViewedTerrainChanged, VIEWED_CACHE, viewedTerrain, viewedTerrainFetch, type ViewedTerrainEnv } from '../../src/lib/viewed-terrain';
import { terrainTilesAround, terrainTileUrl } from '../../src/providers/terrain-tiles';
import { FakeCacheStorage, memoryStorage } from '../fakes/caches';

const DENVER = { lat: 39.7392, lon: -104.9903 };
const DAY = 24 * 60 * 60 * 1000;
const around = terrainTilesAround(DENVER, 12_000).map((t) => terrainTileUrl(t.x, t.y));
const [A, B, C] = around;

/** Where terrain is kept: Cache Storage in a browser, IndexedDB in the apps. */
const STORES: [string, () => Store][] = [
  ['Cache Storage', () => new FakeCacheStorage().asCacheStorage],
  ['IndexedDB', () => idbStore(new IDBFactory())],
];

/** Terrain tiles of 1,000 bytes each. */
function setup(store: Store, maxBytes = 1e6) {
  const net = { down: false, asked: [] as string[] };
  let clock = Date.parse('2026-12-17T18:00:00Z');
  const env: ViewedTerrainEnv = {
    store,
    storage: memoryStorage(),
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      net.asked.push(String(input));
      if (init?.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      if (net.down) throw new TypeError('Failed to fetch');
      return new Response(new Uint8Array(1000), { headers: { 'content-type': 'image/png' } });
    }) as typeof fetch,
    now: () => clock,
    maxBytes,
  };
  const kept = async () => (await (await store.open(VIEWED_CACHE)).keys()).map((k) => k.url).sort();
  return {
    env,
    net,
    kept,
    later: (days: number) => (clock += days * DAY),
    /** Fetches a tile and waits until it is stored. */
    async view(url: string) {
      const res = await viewedTerrainFetch(url, env);
      expect((await res.arrayBuffer()).byteLength).toBe(1000);
      await expect.poll(kept).toContain(url);
      await expect.poll(() => viewedTerrain(env).tiles).toBe((await kept()).length);
    },
  };
}

describe.each(STORES)('terrain of viewed places, in %s', (_, newStore) => {
  it('stays on the device once used', async () => {
    const t = setup(newStore());
    let changes = 0;
    const stop = onViewedTerrainChanged(() => changes++);
    await t.view(A);
    expect(viewedTerrain(t.env)).toEqual({ tiles: 1, bytes: 1000 });
    expect(changes).toBe(1);
    stop();
    t.net.down = true;
    const res = await viewedTerrainFetch(A, t.env);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect((await res.arrayBuffer()).byteLength).toBe(1000);
    expect(t.net.asked).toEqual([A]);
    await expect(viewedTerrainFetch(B, t.env)).rejects.toThrow('Failed to fetch');
  });

  it('leaves the tiles of a saved area to the area', async () => {
    const store = newStore();
    const t = setup(store);
    await (await store.open(OFFLINE_CACHE)).put(A, new Response('saved with an area'));
    expect(await (await viewedTerrainFetch(A, t.env)).text()).toBe('saved with an area');
    expect(await keepSurroundings(DENVER, 12_000, undefined, t.env)).toBe(around.length - 1);
    expect(t.net.asked.sort()).toEqual(around.slice(1).sort());
    expect(await t.kept()).toEqual(around.slice(1).sort());
  });

  it('is followed by its surroundings, without fetching a tile twice', async () => {
    const t = setup(newStore());
    await t.view(B);
    expect(await keepSurroundings(DENVER, 12_000, undefined, t.env)).toBe(around.length - 1);
    expect(t.net.asked.sort()).toEqual([...around].sort());
    expect(await t.kept()).toEqual([...around].sort());
    expect(await keepSurroundings(DENVER, 12_000, undefined, t.env)).toBe(0);
    expect(t.net.asked).toHaveLength(around.length);
  });

  it('stops quietly when the connection goes, or the user moves on', async () => {
    const t = setup(newStore());
    t.net.down = true;
    expect(await keepSurroundings(DENVER, 12_000, undefined, t.env)).toBe(0);
    expect(t.net.asked).toHaveLength(1);
    t.net.down = false;
    expect(await keepSurroundings(DENVER, 12_000, AbortSignal.abort(), t.env)).toBe(0);
    expect(t.net.asked).toHaveLength(1);
  });

  it('makes room by dropping the tiles unused for longest', async () => {
    const t = setup(newStore(), 2500);
    await t.view(A);
    t.later(1);
    await t.view(B);
    t.later(1);
    await t.view(A); // used again: B is now the oldest
    await viewedTerrainFetch(C, t.env);
    await expect.poll(t.kept).toEqual([A, C].sort());
    expect(viewedTerrain(t.env)).toEqual({ tiles: 2, bytes: 2000 });
  });

  it('can be cleared', async () => {
    const t = setup(newStore());
    await t.view(A);
    await clearViewedTerrain(t.env);
    expect(viewedTerrain(t.env)).toEqual({ tiles: 0, bytes: 0 });
    expect(await t.kept()).toEqual([]);
  });

  it('is listed again when the list was lost', async () => {
    const t = setup(newStore());
    await t.view(A);
    t.env.storage.setItem('cim:v1:viewed-terrain', '[damaged');
    expect(viewedTerrain(t.env)).toEqual({ tiles: 0, bytes: 0 });
    await viewedTerrainFetch(A, t.env);
    expect(viewedTerrain(t.env)).toEqual({ tiles: 1, bytes: 1000 });
    expect(t.net.asked).toEqual([A]);
  });
});

describe('terrain of viewed places', () => {
  it('gives half its room back when the device is full, and the search still gets its tile', async () => {
    const caches = new FakeCacheStorage();
    const t = setup(caches.asCacheStorage);
    for (const url of [A, B]) await t.view(url);
    const cache = await caches.open(VIEWED_CACHE);
    cache.put = async () => {
      throw new DOMException('No room.', 'QuotaExceededError');
    };
    const res = await viewedTerrainFetch(C, t.env);
    expect((await res.arrayBuffer()).byteLength).toBe(1000);
    await expect.poll(() => viewedTerrain(t.env)).toEqual({ tiles: 1, bytes: 1000 });
    expect(await t.kept()).toHaveLength(1);
  });

  it('comes from the network alone where nothing can be stored', async () => {
    const asked: string[] = [];
    const real = globalThis.fetch;
    globalThis.fetch = (async (url: string) => (asked.push(url), new Response('tile'))) as typeof fetch;
    try {
      expect(await (await viewedTerrainFetch(A, null)).text()).toBe('tile');
      expect(await keepSurroundings(DENVER, 12_000, undefined, null)).toBe(0);
      expect(asked).toEqual([A]);
    } finally {
      globalThis.fetch = real;
    }
  });
});
