import 'fake-indexeddb/auto'; // IDBKeyRange and the other globals a browser has
import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { idbStore, OFFLINE_CACHE } from '../../src/lib/offline-store';

const TILE = 'https://site.test/ocid/t/159/-420.csv.gz';

const text = async (res: Response | undefined) => (res ? res.text() : undefined);

describe('saved files in IndexedDB, as the apps keep them', () => {
  it('keeps a response with its status, type and body', async () => {
    const cache = await idbStore(new IDBFactory()).open(OFFLINE_CACHE);
    await cache.put(`${TILE}?v=1`, new Response('radio,mcc\n', { status: 200, headers: { 'content-type': 'text/csv' } }));
    const res = await cache.match(`${TILE}?v=1`);
    expect(res?.status).toBe(200);
    expect(res?.headers.get('content-type')).toBe('text/csv');
    expect(await text(res)).toBe('radio,mcc\n');
    // Another version of the file is another file, unless asked to ignore the query.
    expect(await cache.match(`${TILE}?v=2`)).toBeUndefined();
    expect(await text(await cache.match(`${TILE}?v=2`, { ignoreSearch: true }))).toBe('radio,mcc\n');
  });

  it('keeps binary files byte for byte', async () => {
    const cache = await idbStore(new IDBFactory()).open(OFFLINE_CACHE);
    const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 255, 128]);
    await cache.put(new Request('https://tiles.test/11/1/2.png'), new Response(png, { headers: { 'content-type': 'image/png' } }));
    const res = await cache.match(new URL('https://tiles.test/11/1/2.png'));
    expect(new Uint8Array(await res!.arrayBuffer())).toEqual(png);
  });

  it('ignoring the query, answers with the newest saved version', async () => {
    let now = 1000;
    const cache = await idbStore(new IDBFactory(), () => now).open(OFFLINE_CACHE);
    await cache.put(`${TILE}?v=1`, new Response('one'));
    now = 2000;
    await cache.put(`${TILE}?v=2`, new Response('two'));
    expect(await text(await cache.match(`${TILE}?v=3`, { ignoreSearch: true }))).toBe('two');
    expect(await text(await cache.match(TILE, { ignoreSearch: true }))).toBe('two');
    now = 3000;
    await cache.put(`${TILE}?v=1`, new Response('one again'));
    expect(await text(await cache.match(`${TILE}?v=3`, { ignoreSearch: true }))).toBe('one again');
    expect(await cache.match('https://site.test/ocid/t/159/-421.csv.gz', { ignoreSearch: true })).toBeUndefined();
  });

  it('lists, replaces and deletes files, each cache on its own', async () => {
    const store = idbStore(new IDBFactory());
    const a = await store.open('a');
    const b = await store.open('b');
    await a.put(`${TILE}?v=1`, new Response('1'));
    await a.put(`${TILE}?v=1`, new Response('1 again'));
    await a.put('https://site.test/ocid/manifest.json', new Response('{}'));
    await b.put(`${TILE}?v=1`, new Response('b'));
    expect((await a.keys()).map((k) => k.url).sort()).toEqual(['https://site.test/ocid/manifest.json', `${TILE}?v=1`]);
    expect((await b.keys()).map((k) => k.url)).toEqual([`${TILE}?v=1`]);
    expect(await text(await a.match(`${TILE}?v=1`))).toBe('1 again');
    expect(await a.delete(`${TILE}?v=1`)).toBe(true);
    expect(await a.delete(`${TILE}?v=1`)).toBe(false);
    expect(await a.match(`${TILE}?v=1`, { ignoreSearch: true })).toBeUndefined();
    expect(await text(await b.match(`${TILE}?v=1`))).toBe('b');
  });

  it('still has the files the next time the app opens', async () => {
    const idb = new IDBFactory();
    await (await idbStore(idb).open(OFFLINE_CACHE)).put(`${TILE}?v=1`, new Response('kept'));
    const later = await idbStore(idb).open(OFFLINE_CACHE);
    expect(await text(await later.match(`${TILE}?v=1`))).toBe('kept');
  });

  it('tries the database again after it failed to open', async () => {
    const real = new IDBFactory();
    let broken = true;
    const flaky = {
      open(name: string, version?: number) {
        if (!broken) return real.open(name, version);
        const req: { error: DOMException; onerror: (() => void) | null } = { error: new DOMException('The disk is full.', 'UnknownError'), onerror: null };
        setTimeout(() => req.onerror?.());
        return req;
      },
    } as unknown as IDBFactory;
    const cache = await idbStore(flaky).open(OFFLINE_CACHE);
    await expect(cache.match(TILE)).rejects.toThrow('The disk is full.');
    broken = false;
    await cache.put(TILE, new Response('saved'));
    expect(await text(await cache.match(TILE))).toBe('saved');
  });
});
