import { describe, expect, it } from 'vitest';
import { dataKind, savedCopyFetch } from '../../src/lib/data-fetch';
import { OFFLINE_CACHE } from '../../src/lib/offline-store';
import { TERRAIN_TILES } from '../../src/providers/terrain-tiles';
import { FakeCacheStorage } from '../fakes/caches';

const SITE = 'https://site.test/app/';
const TILE = `${SITE}ocid/t/159/-420.csv.gz`;
const MANIFEST = `${SITE}ocid/manifest.json`;
const TERRAIN = `${TERRAIN_TILES}/11/420/780.png`;

describe('which requests saved areas answer', () => {
  it('tells tiles and manifests from everything else', () => {
    expect(dataKind(`${TILE}?v=20261217T120500Z`, 'GET', SITE)).toBe('tile');
    expect(dataKind(`${SITE}osm/t/159/-420.json?v=1`, 'GET', SITE)).toBe('tile');
    expect(dataKind(TERRAIN, 'get', SITE)).toBe('tile');
    expect(dataKind(MANIFEST, 'GET', SITE)).toBe('manifest');
    expect(dataKind(`${SITE}osm/manifest.json?t=1`, 'GET', SITE)).toBe('manifest');
    expect(dataKind(TILE, 'POST', SITE)).toBeNull();
    expect(dataKind(`${SITE}index.html`, 'GET', SITE)).toBeNull();
    expect(dataKind(`${SITE}places/zips.json`, 'GET', SITE)).toBeNull();
    expect(dataKind('https://other.test/app/ocid/t/159/-420.csv.gz', 'GET', SITE)).toBeNull();
    expect(dataKind('https://opencellid.org/cell/getInArea?BBOX=1,2,3,4', 'GET', SITE)).toBeNull();
  });
});

/** A network that answers from `files`, or fails once `down` is set; and a store with saved copies. */
function setup(files: Record<string, string> = {}) {
  const net = { down: false, hang: false, asked: [] as string[] };
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    net.asked.push(url);
    if (init?.signal?.aborted) throw new DOMException('Stopped.', 'AbortError');
    if (net.hang) return new Promise<Response>(() => {});
    if (net.down) throw new TypeError('Failed to fetch');
    return url in files ? new Response(files[url]) : new Response('Not found', { status: 404 });
  }) as typeof globalThis.fetch;
  const storage = new FakeCacheStorage();
  const save = async (url: string, body: string) => (await storage.open(OFFLINE_CACHE)).put(url, new Response(body));
  const get = savedCopyFetch({ fetch, store: () => storage.asCacheStorage, base: () => SITE, timeoutMs: 50 });
  return { net, save, get };
}

describe('the data fetch, with saved areas', () => {
  it('serves a tile from its saved copy, without asking the network', async () => {
    const s = setup({ [`${TILE}?v=2`]: 'network' });
    await s.save(`${TILE}?v=2`, 'saved');
    expect(await (await s.get(`${TILE}?v=2`)).text()).toBe('saved');
    expect(s.net.asked).toEqual([]);
  });

  it('asks the network for a tile it has not saved, even with another version saved', async () => {
    const s = setup({ [`${TILE}?v=2`]: 'network' });
    await s.save(`${TILE}?v=1`, 'yesterday');
    expect(await (await s.get(`${TILE}?v=2`)).text()).toBe('network');
    expect(s.net.asked).toEqual([`${TILE}?v=2`]);
  });

  it('with no signal, makes do with another version of the tile', async () => {
    const s = setup();
    await s.save(`${TILE}?v=1`, 'yesterday');
    s.net.down = true;
    expect(await (await s.get(`${TILE}?v=2`)).text()).toBe('yesterday');
    await expect(s.get(`${SITE}ocid/t/160/-420.csv.gz?v=2`)).rejects.toThrow('Failed to fetch');
  });

  it('does not answer a stopped request from the saved copies', async () => {
    const s = setup();
    await s.save(`${TILE}?v=1`, 'yesterday');
    await expect(s.get(`${TILE}?v=2`, { signal: AbortSignal.abort() })).rejects.toThrow('Stopped.');
  });

  it('asks the network for a manifest first, and uses the saved one without signal', async () => {
    const s = setup({ [MANIFEST]: '{"version":"new"}' });
    await s.save(MANIFEST, '{"version":"saved"}');
    expect(await (await s.get(MANIFEST, { cache: 'no-cache' })).text()).toBe('{"version":"new"}');
    s.net.down = true;
    expect(await (await s.get(MANIFEST, { cache: 'no-cache' })).text()).toBe('{"version":"saved"}');
  });

  it('stops waiting for a slow network and uses the saved manifest', async () => {
    const s = setup();
    await s.save(MANIFEST, '{"version":"saved"}');
    s.net.hang = true;
    expect(await (await s.get(MANIFEST)).text()).toBe('{"version":"saved"}');
  });

  it('passes on the failure when nothing is saved', async () => {
    const s = setup();
    s.net.down = true;
    await expect(s.get(MANIFEST)).rejects.toThrow('Failed to fetch');
    s.net.down = false;
    s.net.hang = true;
    await expect(s.get(MANIFEST)).rejects.toThrow('The site took too long to answer.');
  });

  it('sends anything else straight to the network', async () => {
    const s = setup({ [`${SITE}index.html`]: 'page' });
    await s.save(`${SITE}index.html`, 'saved page');
    expect(await (await s.get(`${SITE}index.html`)).text()).toBe('page');
    s.net.down = true;
    await expect(s.get(`${SITE}index.html`)).rejects.toThrow('Failed to fetch');
    await expect(s.get(TILE, { method: 'POST' })).rejects.toThrow('Failed to fetch');
  });

  it('goes straight to the network where nothing can be saved', async () => {
    const asked: string[] = [];
    const get = savedCopyFetch({
      fetch: (async (input: RequestInfo | URL) => {
        asked.push(String(input));
        return new Response('network');
      }) as typeof fetch,
      store: () => null,
      base: () => SITE,
    });
    expect(await (await get(`${TILE}?v=1`)).text()).toBe('network');
    expect(asked).toEqual([`${TILE}?v=1`]);
  });
});
