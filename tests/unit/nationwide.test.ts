import 'fake-indexeddb/auto'; // IDBKeyRange and the other globals a browser has
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { nationwide, readNationwide, resetNationwide, siteOffer, updateNationwide, type NationwideEnv } from '../../src/lib/nationwide';
import { idbStore, type Store } from '../../src/lib/offline-store';
import { PACK_CACHE } from '../../src/lib/packs';
import { loadDaily, resetDailyCache } from '../../src/providers/daily';
import { loadStructures, resetMastCache } from '../../src/providers/osm';
import { destination } from '../../src/lib/geo';
import { FakeCacheStorage } from '../fakes/caches';
import { dailyFixture, dailySite, type DailyFixture } from '../fakes/daily';
import { packedDaily, packedMasts } from '../fakes/packs';

const DENVER = { lat: 39.7392, lon: -104.9903 };
const OMAHA = { lat: 41.2565, lon: -95.9345 };
const MIAMI = { lat: 25.7617, lon: -80.1918 };
const SITE = 'https://site.test/';
const DAY = 24 * 60 * 60 * 1000;

afterEach(() => {
  resetNationwide();
  resetDailyCache();
  resetMastCache();
  vi.useRealTimers();
});

/** Where the copy is kept: Cache Storage in a browser, IndexedDB in the apps. */
const STORES: [string, () => Store][] = [
  ['Cache Storage', () => new FakeCacheStorage().asCacheStorage],
  ['IndexedDB', () => idbStore(new IDBFactory())],
];

/** A site with cells near three cities, one pack each, and masts near two of them. */
function fakeSite(store: Store) {
  const net = { down: false, asked: [] as string[], answer: null as ((path: string, init?: RequestInit) => Response | null | Promise<Response | null>) | null };
  let clock = Date.parse('2026-12-17T18:00:00Z');
  let daily: DailyFixture;
  let cells: ReturnType<typeof packedDaily>;
  let masts: ReturnType<typeof packedMasts>;
  /** Publishes new daily files. The towers near Omaha and Miami go by number: another number changes that pack alone. */
  const publish = (iso: string, { omaha = 2, miami = 3, packs = true } = {}) => {
    const fx = dailyFixture([...dailySite(destination(DENVER, 90, 3000), 310, 410, 1), ...dailySite(OMAHA, 310, 410, omaha), ...dailySite(MIAMI, 311, 480, miami)]);
    const stamped = { ...fx.manifest, version: iso.replace(/[-:]/g, ''), generated: iso, files: [{ ...fx.manifest.files[0], downloaded: iso }] };
    daily = { ...fx, manifest: stamped };
    cells = packs ? packedDaily(daily) : { manifest: stamped, packs: new Map() };
  };
  const publishMasts = (iso: string) => {
    masts = packedMasts(
      [
        { id: 1, lat: 39.75, lon: -105, tags: { man_made: 'mast' } },
        { id: 2, lat: 25.77, lon: -80.2, tags: { man_made: 'tower', height: '90' } },
      ],
      iso,
    );
  };
  publish('2026-12-17T12:05:00Z');
  publishMasts('2026-12-16T04:00:00Z');

  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace(SITE, '').replace(/\?.*$/, '');
    net.asked.push(path);
    if (net.down) throw new TypeError('Failed to fetch');
    const special = await net.answer?.(path, init);
    if (special) return special;
    if (path === 'ocid/manifest.json') return Response.json(cells.manifest);
    if (path === 'osm/manifest.json') return Response.json(masts.manifest);
    const pack = cells.packs.get(path.replace('ocid/', '')) ?? masts.packs.get(path.replace('osm/', ''));
    if (pack) return new Response(pack as Uint8Array<ArrayBuffer>);
    const tile = daily.files.get(path.replace('ocid/', ''));
    return tile === undefined ? new Response('Not found', { status: 404 }) : new Response(tile);
  }) as typeof fetch;
  const env: NationwideEnv = {
    store,
    fetchImpl,
    daily: { base: `${SITE}ocid/`, store },
    masts: { base: `${SITE}osm/`, store },
    now: () => clock,
    wait: async () => {},
  };
  return {
    env,
    net,
    publish,
    publishMasts,
    later: (ms: number) => (clock += ms),
    /** The paths asked for since the last look. */
    asked: () => net.asked.splice(0),
    kept: async () => (await (await store.open(PACK_CACHE)).keys()).map((k) => k.url.replace(SITE, '')).sort(),
    /** Towers near a place, as a search finds them. */
    towers: async (at: { lat: number; lon: number }) => (await loadDaily(at, { ...env.daily, fetchImpl, radiiM: [12_000] })).towers.length,
  };
}

const isPack = (path: string) => path.includes('/p/');

describe.each(STORES)('every tower on the device, in %s', (_, newStore) => {
  it('downloads all packs, the nearest first; then searches anywhere ask nothing of the network', async () => {
    const site = fakeSite(newStore());
    await readNationwide(site.env);
    expect(nationwide()).toMatchObject({ known: true, cells: null, masts: null });

    expect(await updateNationwide('weekly', { env: site.env, near: { lat: 41, lon: -96 } })).toBe(true);
    const packs = site.asked().filter(isPack);
    expect(packs.map((p) => p.replace(/\..*/, ''))).toEqual(['ocid/p/8/-20', 'ocid/p/7/-21', 'osm/p/7/-21', 'ocid/p/5/-17', 'osm/p/5/-17']);
    expect(nationwide()).toMatchObject({
      cells: { version: '20261217T120500Z', date: '2026-12-17T12:05:00Z', count: 9, complete: true },
      masts: { version: '20261216T040000Z', date: '2026-12-16T04:00:00Z', count: 2, complete: true },
      label: 'the United States',
      progress: null,
      error: null,
    });
    expect(nationwide().cells!.bytes).toBeGreaterThan(300);

    site.net.down = true;
    for (const at of [DENVER, OMAHA, MIAMI]) expect(await site.towers(at)).toBe(1);
    const masts = await loadStructures(MIAMI, 5000, undefined, { ...site.env.masts, fetchImpl: site.env.fetchImpl });
    expect(masts).toEqual([expect.objectContaining({ id: 'osm:node/2', lat: 25.77, lon: -80.2, heightM: 90 })]);
    expect(site.asked()).toEqual([]);
  });

  it('carries on where a lost connection stopped it, and uses what it has meanwhile', async () => {
    const site = fakeSite(newStore());
    // Only the pack nearest the user gets through.
    site.net.answer = (path) => {
      if (isPack(path) && !path.startsWith('ocid/p/7/')) throw new TypeError('Failed to fetch');
      return null;
    };
    expect(await updateNationwide('weekly', { env: site.env, near: DENVER })).toBe(false);
    expect(nationwide()).toMatchObject({ cells: { complete: false }, progress: null, error: 'The connection was lost. What has arrived is kept, and the next download carries on from there.' });
    site.asked();
    site.net.down = true;
    expect(await site.towers(DENVER)).toBe(1);
    await expect(site.towers(OMAHA)).rejects.toThrow('Could not download the daily files. Check your connection.');
    site.asked();

    // Back online: the site answers for a place not here yet, and the rest of the packs follow.
    site.net.down = false;
    site.net.answer = null;
    expect(await site.towers(OMAHA)).toBe(1);
    expect(site.asked()).toEqual(['ocid/t/165/-384.csv.gz']);
    expect(await updateNationwide('weekly', { env: site.env, near: DENVER })).toBe(true);
    const packs = site.asked().filter(isPack);
    expect(packs).toHaveLength(4);
    expect(packs.some((p) => p.startsWith('ocid/p/7/'))).toBe(false);
    expect(nationwide()).toMatchObject({ cells: { complete: true }, masts: { complete: true }, error: null });
  });

  it('updates with only the packs that changed, and drops the old ones', async () => {
    const site = fakeSite(newStore());
    await updateNationwide('weekly', { env: site.env });
    const before = await site.kept();
    site.asked();
    site.publish('2026-12-25T12:05:00Z', { omaha: 22 }); // another tower near Omaha
    site.later(8 * DAY);

    // While the changed pack is on its way, searches use the copy from before.
    let during = -1;
    site.net.answer = async (path) => {
      if (isPack(path)) {
        expect(nationwide().cells).toMatchObject({ version: '20261217T120500Z', complete: true });
        during = await site.towers(OMAHA);
      }
      return null;
    };
    expect(await updateNationwide('weekly', { env: site.env })).toBe(true);
    expect(during).toBe(1);
    const asked = site.asked();
    expect(asked.filter(isPack).map((p) => p.replace(/\..*/, ''))).toEqual(['ocid/p/8/-20']);
    expect(nationwide().cells).toMatchObject({ version: '20261225T120500Z', complete: true });
    const after = await site.kept();
    expect(after).toHaveLength(before.length);
    expect(after.filter((u) => !before.includes(u))).toEqual(asked.filter(isPack));
    site.net.down = true;
    const [tower] = (await loadDaily(OMAHA, { ...site.env.daily, fetchImpl: site.env.fetchImpl, radiiM: [12_000] })).towers;
    expect(tower.cells[0].cid).toBe(22 * 256 + 1);
  });

  it('keeps to the policy: a copy that is recent enough asks nothing of the site', async () => {
    const site = fakeSite(newStore());
    await updateNationwide('weekly', { env: site.env });
    site.asked();

    site.publish('2026-12-18T12:05:00Z', { omaha: 22 });
    site.later(DAY);
    expect(await updateNationwide('weekly', { env: site.env })).toBe(true);
    expect(site.asked()).toEqual([]);
    expect(await updateNationwide('daily', { env: site.env })).toBe(true);
    expect(site.asked()).toEqual(['ocid/manifest.json', expect.stringMatching(/^ocid\/p\/8\/-20\./)]);
    expect(nationwide().cells!.version).toBe('20261218T120500Z');

    // A week on, but the site has the same data, published again: noted, and left alone.
    site.publish('2026-12-18T12:05:00Z', { omaha: 22 });
    site.later(8 * DAY);
    site.publishMasts('2026-12-23T04:00:00Z');
    expect(await updateNationwide('weekly', { env: site.env })).toBe(true);
    expect(site.asked()).toEqual(['ocid/manifest.json', 'osm/manifest.json']);
    expect(nationwide().masts!.version).toBe('20261223T040000Z'); // the same masts, seen again
    expect(nationwide().siteDate).toBe('2026-12-18T12:05:00Z');
  });

  it('"now" takes any newer build, and says what it would fetch', async () => {
    const site = fakeSite(newStore());
    expect(await siteOffer(site.env)).toMatchObject({ cells: true, date: '2026-12-17T12:05:00Z' });
    await updateNationwide('now', { env: site.env });
    expect(await siteOffer(site.env)).toEqual({ cells: true, bytes: 0, date: null });
    site.publish('2026-12-17T14:00:00Z', { omaha: 22 });
    const offer = await siteOffer(site.env);
    expect(offer).toMatchObject({ cells: true, date: '2026-12-17T14:00:00Z' });
    expect(offer!.bytes).toBeGreaterThan(100);
    expect(offer!.bytes).toBeLessThan(nationwide().cells!.bytes);
    expect(await updateNationwide('now', { env: site.env })).toBe(true);
    expect(nationwide().cells!.version).toBe('20261217T140000Z');
    site.net.down = true;
    expect(await siteOffer(site.env)).toBeNull();
    expect(await updateNationwide('now', { env: site.env })).toBe(false);
    expect(nationwide().error).toBe('Could not reach the site. Check your connection.');
  });

  it('starts again on the new files when the site publishes them mid-download', async () => {
    const site = fakeSite(newStore());
    site.net.answer = (path) => {
      if (!isPack(path)) return null;
      site.net.answer = null;
      site.publish('2026-12-18T12:05:00Z', { omaha: 22 });
      return null; // and this pack, by its old name, may be gone
    };
    // From Omaha outwards, so the pack that changes is the first asked for.
    expect(await updateNationwide('weekly', { env: site.env, near: OMAHA })).toBe(false);
    expect(nationwide().error).toBe('The site published newer files in the meantime. The next download fetches those.');
    expect(await updateNationwide('weekly', { env: site.env, near: OMAHA })).toBe(true);
    expect(nationwide()).toMatchObject({ cells: { version: '20261218T120500Z', complete: true }, error: null });
    expect((await site.kept()).filter((u) => u.startsWith('ocid/p/'))).toHaveLength(3);
  });

  it('keeps nothing that is not a pack, such as a Wi-Fi sign-in page', async () => {
    const site = fakeSite(newStore());
    site.net.answer = (path) => (isPack(path) ? new Response('<html>Sign in to continue</html>') : null);
    expect(await updateNationwide('weekly', { env: site.env })).toBe(false);
    expect((await site.kept()).filter(isPack)).toEqual([]);
    // Nor a pack cut short.
    site.net.answer = (path) => (isPack(path) ? new Response(new Uint8Array([0x1f, 0x8b, 8, 0, 0])) : null);
    expect(await updateNationwide('weekly', { env: site.env })).toBe(false);
    expect((await site.kept()).filter(isPack)).toEqual([]);
  });

  it('does not go back to an older copy of the manifest', async () => {
    const site = fakeSite(newStore());
    await updateNationwide('weekly', { env: site.env });
    site.publish('2026-12-10T12:05:00Z', { omaha: 22 });
    expect(await updateNationwide('now', { env: site.env })).toBe(true);
    expect(nationwide().cells!.version).toBe('20261217T120500Z');
  });

  it('fetches again what went missing from a complete copy', async () => {
    const store = newStore();
    const site = fakeSite(store);
    await updateNationwide('weekly', { env: site.env });
    const [lost] = (await site.kept()).filter((u) => u.startsWith('ocid/p/7/'));
    await (await store.open(PACK_CACHE)).delete(`${SITE}${lost}`);
    resetNationwide();
    resetDailyCache();
    site.asked();
    expect(await site.towers(DENVER)).toBe(1); // from the site, meanwhile
    expect(site.asked()).toEqual(['ocid/t/158/-420.csv.gz']);
    expect((await readNationwide(site.env)).cells!.complete).toBe(false);
    expect(await updateNationwide('weekly', { env: site.env })).toBe(true);
    expect(site.asked()).toEqual(['ocid/manifest.json', lost]);
    expect(nationwide().cells!.complete).toBe(true);
  });

  it('does not pile up packs from updates that were cut short', async () => {
    const site = fakeSite(newStore());
    await updateNationwide('weekly', { env: site.env });
    const before = await site.kept();
    // Every time the new pack for Omaha gets through and the one for Miami does not.
    site.net.answer = (path) => {
      if (path.startsWith('ocid/p/5/')) throw new TypeError('Failed to fetch');
      return null;
    };
    const left = async () => (await site.kept()).filter((u) => !before.includes(u)).map((u) => u.replace(/\..*/, ''));
    site.publish('2026-12-18T12:05:00Z', { omaha: 22, miami: 33 });
    expect(await updateNationwide('now', { env: site.env, near: OMAHA })).toBe(false);
    expect(await left()).toEqual(['ocid/p/8/-20']);
    site.publish('2026-12-19T12:05:00Z', { omaha: 222, miami: 333 });
    expect(await updateNationwide('now', { env: site.env, near: OMAHA })).toBe(false);
    expect(await left()).toEqual(['ocid/p/8/-20']);
    // All the while the copy from before is whole.
    expect(await site.kept()).toEqual(expect.arrayContaining(before));
    expect(nationwide().cells).toMatchObject({ version: '20261217T120500Z', complete: true });
  });

  it('carries on under the new policy when one is chosen mid-download', async () => {
    const site = fakeSite(newStore());
    const ac = new AbortController();
    let after: Promise<boolean> | null = null;
    site.net.answer = (path) => {
      if (isPack(path) && !after) {
        ac.abort();
        after = updateNationwide('daily', { env: site.env });
      }
      return null;
    };
    expect(await updateNationwide('weekly', { env: site.env, signal: ac.signal })).toBe(false);
    expect(await after).toBe(true);
    expect(nationwide()).toMatchObject({ cells: { complete: true }, masts: { complete: true }, error: null });
  });

  it('does not take a site that fails to answer for one with no masts', async () => {
    const site = fakeSite(newStore());
    site.net.answer = (path) => (path === 'osm/manifest.json' ? new Response('Busy', { status: 503 }) : null);
    expect(await updateNationwide('weekly', { env: site.env })).toBe(false);
    expect(nationwide().error).toBe('Could not reach the site. Check your connection.');
    site.net.answer = null;
    expect(await updateNationwide('weekly', { env: site.env })).toBe(true);
    expect(nationwide().masts!.complete).toBe(true);
  });

  it('stops when asked, without calling it a failure', async () => {
    const site = fakeSite(newStore());
    const ac = new AbortController();
    site.net.answer = (path) => {
      if (isPack(path)) ac.abort();
      return null;
    };
    expect(await updateNationwide('weekly', { env: site.env, signal: ac.signal })).toBe(false);
    expect(nationwide()).toMatchObject({ progress: null, error: null, cells: { complete: false } });
  });

  it('leaves a site without packs alone', async () => {
    const site = fakeSite(newStore());
    site.publish('2026-12-17T12:05:00Z', { packs: false });
    site.net.answer = (path) => (path === 'osm/manifest.json' ? new Response('Not found', { status: 404 }) : null);
    expect(await siteOffer(site.env)).toEqual({ cells: false, bytes: 0, date: null });
    expect(await updateNationwide('weekly', { env: site.env })).toBe(true);
    expect(nationwide()).toMatchObject({ known: true, cells: null, masts: null, error: null });
    expect(await site.kept()).toEqual([]);
    expect(await site.towers(DENVER)).toBe(1); // tile by tile, as before
  });

  it('keeps the masts of a site that has no cells', async () => {
    const site = fakeSite(newStore());
    site.net.answer = (path) => (path.startsWith('ocid/') ? new Response('Not found', { status: 404 }) : null);
    expect(await updateNationwide('weekly', { env: site.env })).toBe(true);
    expect(nationwide()).toMatchObject({ cells: null, masts: { complete: true } });
    expect(await siteOffer(site.env)).toEqual({ cells: false, bytes: 0, date: null });
  });
});

describe('every tower on the device', () => {
  it('says when storage runs out', async () => {
    const caches = new FakeCacheStorage();
    const site = fakeSite(caches.asCacheStorage);
    const cache = await caches.open(PACK_CACHE);
    const put = cache.put.bind(cache);
    let room = 3; // the two manifests and one pack
    cache.put = async (req, res) => {
      if (room-- <= 0) throw new DOMException('No room.', 'QuotaExceededError');
      return put(req, res);
    };
    expect(await updateNationwide('weekly', { env: site.env })).toBe(false);
    expect(nationwide().error).toMatch(/^Not enough storage on this device: \d+\.\d MB more is needed\.$/);
  });

  it('gives up on a connection that has gone quiet, not on one that is slow', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const site = fakeSite(new FakeCacheStorage().asCacheStorage);
    let slow = true;
    site.net.answer = (path, init) => {
      if (!path.startsWith('ocid/p/7/')) return null;
      // Sends the first bytes and then nothing, or (when slow) a byte every 20 seconds.
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          init!.signal!.addEventListener('abort', () => c.error(new DOMException('Aborted', 'AbortError')));
          c.enqueue(new Uint8Array([0x1f]));
        },
        async pull(c) {
          if (slow) {
            await new Promise((r) => setTimeout(r, 20_000));
            c.enqueue(new Uint8Array([0]));
          }
        },
      });
      return new Response(body);
    };
    const done = vi.fn();
    void updateNationwide('weekly', { env: site.env }).then(done);
    await vi.advanceTimersByTimeAsync(100_000);
    expect(done).not.toHaveBeenCalled();
    expect(site.net.asked.filter((p) => p.startsWith('ocid/p/7/'))).toHaveLength(1);
    slow = false;
    await vi.advanceTimersByTimeAsync(120_000); // three tries, 30 seconds of silence each
    expect(done).toHaveBeenCalledWith(false);
    expect(site.net.asked.filter((p) => p.startsWith('ocid/p/7/'))).toHaveLength(3);
    expect(nationwide().error).toBe('The connection was lost. What has arrived is kept, and the next download carries on from there.');
  });
});
