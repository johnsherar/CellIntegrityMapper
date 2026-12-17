import { afterEach, describe, expect, it } from 'vitest';
import {
  DailyDataError,
  dailyTiles,
  fetchDailyManifest,
  loadDaily,
  MAX_CELLS,
  parseTileCsv,
  resetDailyCache,
  searchRadiiKm,
} from '../../src/providers/daily';
import { destination, distanceM } from '../../src/lib/geo';
import type { Tower } from '../../src/types';
import { dailyFixture, dailySite, type DailyFixture } from '../fakes/daily';

const DENVER = { lat: 39.7392, lon: -104.9903 };
const BASE = 'https://example.test/ocid/';
const ATT_NEAR = dailySite(destination(DENVER, 45, 3000), 310, 410, 1001); // 3 km
const VZW_FAR = dailySite(destination(DENVER, 0, 40_000), 311, 480, 2002); // 40 km

async function gzip(text: string): Promise<Uint8Array> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Serves a fixture like the site would: gzip tiles (or plain text), 404 for anything else. */
function server(fx: DailyFixture, opts: { plain?: boolean } = {}) {
  const calls: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    const path = url.slice(BASE.length).replace(/\?.*$/, '');
    if (path === 'manifest.json') return new Response(JSON.stringify(fx.manifest));
    const text = fx.files.get(path);
    if (text === undefined) return new Response('not found', { status: 404 });
    return new Response(opts.plain ? text : ((await gzip(text)) as Uint8Array<ArrayBuffer>));
  }) as typeof fetch;
  return { fetchImpl, calls, tileCalls: () => calls.filter((c) => c.includes('/t/')).length };
}

const carriers = (ts: Tower[]) => [...new Set(ts.flatMap((t) => t.cells.map((c) => c.carrierKey)))];

afterEach(() => resetDailyCache());

describe('daily files', () => {
  it('widens through the steps, but not past the distance filter', () => {
    expect(searchRadiiKm(12, true)).toEqual([12, 25, 50, 100]);
    expect(searchRadiiKm(12, false)).toEqual([12]);
    expect(searchRadiiKm(2, true)).toEqual([2, 12, 25, 50, 100]);
    expect(searchRadiiKm(100, true)).toEqual([100]);
    // A 30 km distance filter: 50 km covers it, so 100 km would add nothing.
    expect(searchRadiiKm(12, true, 30)).toEqual([12, 25, 50]);
    expect(searchRadiiKm(12, true, 25)).toEqual([12, 25]);
    expect(searchRadiiKm(12, true, 5)).toEqual([12]);
    expect(searchRadiiKm(50, true, 30)).toEqual([50]);
  });

  it('finds the tiles with data around a point, nearest first', () => {
    const { manifest } = dailyFixture([...ATT_NEAR, ...VZW_FAR]);
    // Denver is in tile 158/-420, which has no data; the AT&T site is just north of it.
    const near = dailyTiles(manifest, DENVER, 12_000);
    expect(near.map((t) => t.key)).toEqual(['159/-420']);
    expect(near[0].dist).toBeLessThan(1500);
    const wide = dailyTiles(manifest, DENVER, 50_000);
    expect(wide.map((t) => t.key)).toEqual(['159/-420', '160/-420']);
    expect(wide[1].dist).toBeGreaterThan(20_000);
    expect(dailyTiles(manifest, DENVER, 1000)).toEqual([]);
  });

  it('parses tiles by their header and skips rows it cannot use', () => {
    const cells = parseTileCsv(
      'lat,lon,radio,mcc,net,cell,area\n39.7,-104.9,LTE,310,410,77,5\n39.7,-104.9,NBIOT,310,410,78,5\nx,-104.9,LTE,310,410,79,5\n',
    );
    expect(cells).toEqual([{ tech: 'LTE', lat: 39.7, lon: -104.9, mcc: 310, mnc: 410, area: 5, cid: 77 }]);
    expect(() => parseTileCsv('a,b\n1,2')).toThrow(DailyDataError);
  });

  it('loads towers within the radius from gzip or plain tiles', async () => {
    for (const plain of [false, true]) {
      resetDailyCache();
      const s = server(dailyFixture([...ATT_NEAR, ...VZW_FAR]), { plain });
      const r = await loadDaily(DENVER, { radiiM: [12_000], base: BASE, fetchImpl: s.fetchImpl });
      expect(r.radiusM).toBe(12_000);
      expect(r.towers).toHaveLength(1);
      expect(r.towers[0].id).toMatch(/^opencellid:310-410:LTE:1001/); // same ids as the live API
      expect(r.towers[0].cells).toHaveLength(3);
      expect(distanceM(DENVER, r.towers[0])).toBeLessThan(3500);
      expect(r.notes.at(-1)).toMatch(/Daily OpenCelliD files from .*: 3 cells → 1 tower within 12 km/);
    }
  });

  it('widens step by step until a tower passes the filters', async () => {
    const s = server(dailyFixture([...ATT_NEAR, ...VZW_FAR]));
    const progress: number[] = [];
    const r = await loadDaily(DENVER, {
      radiiM: [12_000, 25_000, 50_000, 100_000],
      accept: (ts) => carriers(ts).includes('verizon'),
      base: BASE,
      fetchImpl: s.fetchImpl,
      onProgress: (p) => progress.push(p.radiusM),
    });
    expect(r.radiusM).toBe(50_000);
    expect(carriers(r.towers).sort()).toEqual(['att', 'verizon']);
    expect(r.notes[0]).toBe('No towers matched your filters within 12 km, so the search widened to 50 km.');
    // Each tile is downloaded once, however many steps use it.
    expect(s.tileCalls()).toBe(2);
    expect(new Set(progress)).toEqual(new Set([12_000, 50_000]));

    // Nothing anywhere: it goes all the way and says so.
    const none = await loadDaily(DENVER, { radiiM: [12_000, 100_000], accept: () => false, base: BASE, fetchImpl: s.fetchImpl });
    expect(none.radiusM).toBe(100_000);
    expect(none.notes[0]).toBe('No towers match your filters within 100 km.');
    expect(s.tileCalls()).toBe(2); // all from memory
  });

  it('says when a place is outside the files', async () => {
    const s = server(dailyFixture(ATT_NEAR));
    const r = await loadDaily({ lat: 48.8566, lon: 2.3522 }, { radiiM: [12_000, 100_000], accept: (ts) => ts.length > 0, base: BASE, fetchImpl: s.fetchImpl });
    expect(r.towers).toEqual([]);
    expect(r.notes).toEqual([
      'There is no daily data within 100 km of here: the files cover the United States. Elsewhere, use the OpenCelliD API source.',
    ]);
  });

  it('caps the cells one search loads, and does not widen past the cap', async () => {
    const fx = dailyFixture([...ATT_NEAR, ...VZW_FAR]);
    // Pretend both tiles are huge (counts only steer planning).
    fx.manifest.tiles['159/-420'] = MAX_CELLS - 10;
    fx.manifest.tiles['160/-420'] = 50;
    const s = server(fx);
    const wide = await loadDaily(DENVER, { radiiM: [50_000], base: BASE, fetchImpl: s.fetchImpl });
    expect(wide.notes.join(' ')).toMatch(/more than 200,000 cells, so only the part nearest the centre was loaded/);
    expect(s.tileCalls()).toBe(1);

    const widen = await loadDaily(DENVER, { radiiM: [12_000, 50_000], accept: () => false, base: BASE, fetchImpl: s.fetchImpl });
    expect(widen.radiusM).toBe(12_000);
    expect(widen.notes.join(' ')).toMatch(/Stopped widening at 12 km: 50 km would load 200,040 cells/);
  });

  it('reports files that are not set up yet', async () => {
    const missing = (async () => new Response('Not found', { status: 404 })) as typeof fetch;
    await expect(fetchDailyManifest({ base: BASE, fetchImpl: missing })).rejects.toMatchObject({ kind: 'missing' });
    // Some servers answer a missing file with the app's own page.
    const html = (async () => new Response('<!doctype html><html></html>')) as typeof fetch;
    await expect(fetchDailyManifest({ base: BASE, fetchImpl: html, force: true })).rejects.toMatchObject({ kind: 'missing' });
    const offline = (async () => {
      throw new TypeError('Failed to fetch');
    }) as typeof fetch;
    await expect(fetchDailyManifest({ base: BASE, fetchImpl: offline, force: true })).rejects.toMatchObject({ kind: 'network' });
  });
});
