import 'fake-indexeddb/auto'; // IDBKeyRange and the other globals a browser has
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, describe, expect, it } from 'vitest';
import { areasDue, deleteArea, listAreas, OFFLINE_CACHE, planArea, saveArea, updateArea, updateDueAreas, type OfflineEnv } from '../../src/lib/offline';
import { idbStore, type Store } from '../../src/lib/offline-store';
import { resetDailyCache } from '../../src/providers/daily';
import { resetMastCache } from '../../src/providers/osm';
import { terrainTilesAround, terrainTileUrl } from '../../src/providers/terrain-tiles';
import { VIEWED_CACHE } from '../../src/lib/viewed-terrain';
import { destination } from '../../src/lib/geo';
import { dailyFixture, dailySite } from '../fakes/daily';
import { FakeCacheStorage, memoryStorage } from '../fakes/caches';

const DENVER = { lat: 39.7392, lon: -104.9903 };
const GOLDEN = { lat: 39.7555, lon: -105.2211 };
const SITE = 'https://site.test/';

afterEach(() => {
  resetDailyCache();
  resetMastCache();
});

/** Where areas are saved: Cache Storage in a browser, IndexedDB in the apps. */
const STORES: [string, () => Store][] = [
  ['Cache Storage', () => new FakeCacheStorage().asCacheStorage],
  ['IndexedDB', () => idbStore(new IDBFactory())],
];

/** A site with daily files (one build per `version`), masts for the US and terrain tiles. */
function fakeSite(store: Store) {
  let build = { version: '20261217T120500Z', generated: '2026-12-17T12:05:00Z' };
  let down = false;
  const failing = new Set<string>();
  const calls: string[] = [];
  const rows = [...dailySite(destination(DENVER, 90, 3000), 310, 410, 1001), ...dailySite(destination(DENVER, 0, 60_000), 310, 410, 1002)];
  const mastKey = `${Math.floor(DENVER.lat / 0.25)}/${Math.floor(DENVER.lon / 0.25)}`;
  const masts = {
    format: 1,
    version: '20261214T040000Z',
    updated: '2026-12-14T04:00:00Z',
    tileDeg: 0.25,
    boxes: [[24, -125, 50, -65]],
    masts: 1,
    tiles: { [mastKey]: 1 },
  };
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (down || [...failing].some((f) => url.includes(f))) throw new TypeError('Failed to fetch');
    const fx = dailyFixture(rows);
    const manifest = { ...fx.manifest, ...build };
    const path = url.replace(SITE, '').replace(/\?.*$/, '');
    if (path === 'ocid/manifest.json') return Response.json(manifest);
    if (path.startsWith('ocid/')) {
      const text = fx.files.get(path.slice('ocid/'.length));
      // Each build's tiles differ, as real ones would.
      return text ? new Response(`${text}# ${build.version}\n`) : new Response('Not found', { status: 404 });
    }
    if (path === 'osm/manifest.json') return Response.json(masts);
    if (path === `osm/t/${mastKey}.json`) return Response.json({ elements: [{ type: 'node', id: 1, lat: 39.75, lon: -105, tags: { man_made: 'mast' } }] });
    if (url.includes('elevation-tiles-prod')) return new Response(new Uint8Array(1000));
    return new Response('Not found', { status: 404 });
  }) as typeof fetch;
  const kept = { cells: false, masts: false };
  const env: OfflineEnv = {
    caches: store,
    storage: memoryStorage(),
    fetchImpl,
    daily: { base: `${SITE}ocid/` },
    masts: { base: `${SITE}osm/` },
    kept: () => kept,
    now: () => new Date('2026-12-17T18:00:00Z'),
  };
  return {
    env,
    /** Whether the device keeps every tower and mast, apart from saved areas. */
    kept,
    calls,
    cached: async () => (await (await store.open(OFFLINE_CACHE)).keys()).map((k) => k.url).sort(),
    newBuild(version: string, generated: string) {
      build = { version, generated };
      resetDailyCache();
    },
    setDown(v: boolean) {
      down = v;
    },
    failing,
  };
}

describe.each(STORES)('saved offline areas, in %s', (_, newStore) => {
  it('plans the cell, mast and terrain tiles around a point', async () => {
    const site = fakeSite(newStore());
    const plan = await planArea(DENVER, 12, 'Denver, CO', site.env);
    const terrain = terrainTilesAround(DENVER, 12_000).length;
    expect(plan.cells).toEqual({ version: '20261217T120500Z', date: '2026-12-17T12:05:00Z', tiles: 1, count: 3 });
    expect(plan.masts).toEqual({ version: '20261214T040000Z', date: '2026-12-14T04:00:00Z', tiles: 1, count: 1 });
    expect(plan.terrainTiles).toBe(terrain);
    expect(plan.files.map((f) => f.kind).sort()).toEqual(['cells', 'manifest', 'manifest', 'masts', ...Array(terrain).fill('terrain')]);
    // The site 60 km north is outside a 12 km area.
    expect(plan.files.filter((f) => f.kind === 'cells')).toHaveLength(1);
    expect(plan.estimate).toBeGreaterThan(terrain * 90_000);
  });

  it('saves the files and lists the area', async () => {
    const site = fakeSite(newStore());
    const plan = await planArea(DENVER, 12, 'Denver, CO', site.env);
    const progress: number[] = [];
    const area = await saveArea(plan, { env: site.env, onProgress: (p) => progress.push(p.done) });
    expect(progress.at(-1)).toBe(plan.files.length);
    expect(area).toMatchObject({ label: 'Denver, CO', radiusKm: 12, savedAt: '2026-12-17T18:00:00.000Z', missing: 0 });
    expect(area.bytes).toBeGreaterThan(plan.terrainTiles * 1000);
    expect(await site.cached()).toEqual(plan.files.map((f) => f.url).sort());
    expect(area.urls).toEqual(await site.cached());
    expect(listAreas(site.env)).toEqual([area]);
  });

  it('keeps tiles another area uses when one is deleted', async () => {
    const site = fakeSite(newStore());
    const a = await saveArea(await planArea(DENVER, 12, 'Denver', site.env), { env: site.env });
    const b = await saveArea(await planArea(GOLDEN, 12, 'Golden', site.env), { env: site.env });
    const shared = a.urls.filter((u) => b.urls.includes(u));
    expect(shared.length).toBeGreaterThan(2); // the manifests and some terrain
    await deleteArea(a.id, site.env);
    expect(await site.cached()).toEqual(b.urls);
    await deleteArea(b.id, site.env);
    expect(await site.cached()).toEqual([]);
    expect(listAreas(site.env)).toEqual([]);
  });

  it('an update fetches the new build and drops the old, without fetching terrain again', async () => {
    const site = fakeSite(newStore());
    const area = await saveArea(await planArea(DENVER, 12, 'Denver', site.env), { env: site.env });
    site.newBuild('20261218T120500Z', '2026-12-18T12:05:00Z');
    site.calls.length = 0;
    const updated = await updateArea(area, { env: site.env });
    expect(updated.id).toBe(area.id);
    expect(updated.cells?.version).toBe('20261218T120500Z');
    expect(site.calls.some((u) => u.includes('elevation-tiles-prod'))).toBe(false);
    const cached = await site.cached();
    expect(cached.some((u) => u.includes('v=20261218T120500Z'))).toBe(true);
    expect(cached.some((u) => u.includes('v=20261217T120500Z'))).toBe(false);
    expect(listAreas(site.env)).toEqual([updated]);
  });

  it('notes files it could not download, and an update fills them in', async () => {
    const site = fakeSite(newStore());
    site.failing.add('elevation-tiles-prod/terrarium/11/');
    const area = await saveArea(await planArea(DENVER, 12, 'Denver', site.env), { env: site.env });
    expect(area.missing).toBe(area.terrainTiles);
    expect(await areasDue('manual', site.env)).toEqual([]);
    expect((await areasDue('weekly', site.env)).map((a) => a.id)).toEqual([area.id]);
    site.failing.clear();
    expect(await updateDueAreas('weekly', undefined, site.env)).toBe(1);
    expect(listAreas(site.env)[0].missing).toBe(0);
  });

  it('is due for an update by the policy: daily, weekly or never', async () => {
    const site = fakeSite(newStore());
    await saveArea(await planArea(DENVER, 12, 'Denver', site.env), { env: site.env });
    expect(await areasDue('daily', site.env)).toEqual([]);
    site.newBuild('20261218T120500Z', '2026-12-18T12:05:00Z');
    expect(await areasDue('daily', site.env)).toHaveLength(1);
    expect(await areasDue('weekly', site.env)).toEqual([]);
    site.newBuild('20261224T120500Z', '2026-12-24T12:05:00Z');
    expect(await areasDue('weekly', site.env)).toHaveLength(1);
    expect(await areasDue('manual', site.env)).toEqual([]);
  });

  it('holds terrain alone once the device keeps every tower', async () => {
    const site = fakeSite(newStore());
    Object.assign(site.kept, { cells: true, masts: true });
    const plan = await planArea(DENVER, 12, 'Denver', site.env);
    expect(plan).toMatchObject({ cells: null, masts: null });
    expect(new Set(plan.files.map((f) => f.kind))).toEqual(new Set(['terrain']));
    const area = await saveArea(plan, { env: site.env });
    expect(area).toMatchObject({ cells: null, masts: null, missing: 0 });
    // Its terrain never changes, so nothing is asked of the site, and it is never due.
    site.newBuild('20270117T120500Z', '2027-01-17T12:05:00Z');
    expect(await areasDue('daily', site.env)).toEqual([]);
    expect(site.calls.filter((u) => u.startsWith(SITE))).toEqual([]);
  });

  it('drops the towers an area holds once the device keeps them all', async () => {
    const site = fakeSite(newStore());
    const area = await saveArea(await planArea(DENVER, 12, 'Denver', site.env), { env: site.env });
    expect(area.urls.some((u) => u.startsWith(SITE))).toBe(true);
    // The masts are here, the cells not yet: only the masts go.
    site.kept.masts = true;
    expect(await updateDueAreas('weekly', undefined, site.env)).toBe(1);
    expect(listAreas(site.env)[0]).toMatchObject({ id: area.id, cells: { count: 3 }, masts: null });
    site.kept.cells = true;
    site.calls.length = 0;
    expect(await updateDueAreas('weekly', undefined, site.env)).toBe(1);
    const [slim] = listAreas(site.env);
    expect(slim).toMatchObject({ id: area.id, cells: null, masts: null, terrainTiles: area.terrainTiles });
    expect(slim.bytes).toBe(area.terrainTiles * 1000);
    expect((await site.cached()).filter((u) => u.startsWith(SITE))).toEqual([]);
    expect(site.calls).toEqual([]);
    expect(await areasDue('weekly', site.env)).toEqual([]);
  });

  it('takes terrain already on the device because the place was viewed', async () => {
    const store = newStore();
    const site = fakeSite(store);
    Object.assign(site.kept, { cells: true, masts: true });
    const [seen, ...rest] = terrainTilesAround(DENVER, 12_000).map((t) => terrainTileUrl(t.x, t.y));
    await (await store.open(VIEWED_CACHE)).put(seen, new Response(new Uint8Array(700)));
    const area = await saveArea(await planArea(DENVER, 12, 'Denver', site.env), { env: site.env });
    expect(site.calls.sort()).toEqual(rest.sort());
    expect(area).toMatchObject({ missing: 0, bytes: 700 + 1000 * rest.length });
    expect(await site.cached()).toContain(seen);
  });

  it('needs a connection to plan, and keeps nothing from a save that was stopped', async () => {
    const site = fakeSite(newStore());
    site.setDown(true);
    await expect(planArea(DENVER, 12, 'Denver', site.env)).rejects.toThrow('Could not reach this site to save the area. Check your connection.');
    site.setDown(false);
    const plan = await planArea(DENVER, 12, 'Denver', site.env);
    const ac = new AbortController();
    const saving = saveArea(plan, { env: site.env, signal: ac.signal, onProgress: (p) => p.done === 3 && ac.abort() });
    await expect(saving).rejects.toThrow('Saving stopped.');
    expect(await site.cached()).toEqual([]);
    expect(listAreas(site.env)).toEqual([]);
  });
});
