import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadOpenCellId, tilesForCircle, type DownloadFilter } from '../../src/providers/opencellid';
import { carrierName } from '../../src/lib/operators';
import { distanceM } from '../../src/lib/geo';
import { fakeGetInArea, isBusy, squareCells, type FakeCell } from '../fakes/opencellid';

const DENVER = { lat: 39.7392, lon: -104.9903 };
const RADIUS = 1000;
const ATT = { key: 'att', label: 'AT&T' };
const VERIZON = { key: 'verizon', label: 'Verizon' };

let calls: URL[] = [];
let store: Map<string, string>;

beforeEach(() => {
  calls = [];
  store = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() {
      return store.size;
    },
  });
  vi.stubGlobal('fetch', async (url: string) => {
    calls.push(new URL(url));
    return new Response(JSON.stringify(fakeGetInArea(url)), { status: 200 });
  });
});
afterEach(() => vi.unstubAllGlobals());

const load = (filter?: DownloadFilter, budget = 500) => loadOpenCellId(DENVER, RADIUS, 'key', budget, { filter });

/** Every fake cell in range that passes `keep`, as "radio mcc-mnc cellid". */
function expected(keep: (c: FakeCell) => boolean): string[] {
  return tilesForCircle(DENVER, RADIUS)
    .flatMap((t) => squareCells([t.south, t.west, t.north, t.east]))
    .filter((c) => keep(c) && c.radio !== 'NBIOT' && distanceM(DENVER, c) <= RADIUS * 1.15)
    .map((c) => `${c.radio} ${c.mcc}-${c.mnc} ${c.cellid}`)
    .sort();
}

function got(r: Awaited<ReturnType<typeof load>>): string[] {
  return r.towers
    .flatMap((t) => t.cells)
    .map((c) => {
      const [, tech, net, , cid] = c.id.split(':');
      return `${tech} ${net} ${cid}`;
    })
    .sort();
}

describe('OpenCelliD download filter', () => {
  const tiles = tilesForCircle(DENVER, RADIUS);
  const busy = tiles.filter((t) => isBusy(t.south)).length;

  it('downloads every technology and network by default, paging past NB-IoT records', async () => {
    const r = await load();
    expect(calls.every((u) => !u.searchParams.has('radio') && !u.searchParams.has('mcc'))).toBe(true);
    expect(got(r)).toEqual(expected(() => true));
    // A CDMA record's "410" is a system ID, not AT&T's network code.
    const cdma = r.towers.flatMap((t) => t.cells).filter((c) => c.tech === 'CDMA');
    expect(cdma.length).toBeGreaterThan(0);
    expect(cdma.every((c) => c.carrier === 'CDMA network (SID 410)')).toBe(true);
    expect(busy).toBeGreaterThan(0);
    expect(busy).toBeLessThan(tiles.length);
  });

  it('asks only for LTE from AT&T and Verizon: one LTE page per square, then per network in busy squares', async () => {
    const r = await load({ generations: ['4G'], carriers: [ATT, VERIZON] });
    expect(got(r)).toEqual(expected((c) => c.radio === 'LTE' && (c.mnc === 410 || c.mcc === 311)));
    expect(calls.every((u) => u.searchParams.get('radio') === 'LTE')).toBe(true);
    // Round 1: one request per square without a network; round 2: AT&T 310-410 plus Verizon
    // 311-480 (main codes) and 311-481 (seen in the area), only in busy squares.
    const first = calls.filter((u) => !u.searchParams.has('mcc'));
    expect(first.length).toBe(tiles.length);
    expect(first.every((u) => u.searchParams.get('offset') === '0')).toBe(true);
    const codes = new Set(calls.filter((u) => u.searchParams.has('mcc')).map((u) => `${u.searchParams.get('mcc')}-${u.searchParams.get('mnc')}`));
    expect([...codes].sort()).toEqual(['310-410', '311-480', '311-481']);
    expect(calls.length).toBe(tiles.length + busy * 3);
    expect(r.notes.join(' ')).toContain('(LTE · AT&T, Verizon)');
    // Other carriers seen on the way are offered for the next search.
    expect(r.nearbyCarriers?.map((c) => c.label)).toEqual(expect.arrayContaining(['AT&T', 'Verizon', 'T-Mobile']));
  });

  it('skips CDMA when networks are chosen, and keeps AT&T 3G (UMTS)', async () => {
    const r = await load({ generations: ['3G', '4G'], carriers: [ATT, VERIZON] });
    expect(calls.some((u) => u.searchParams.get('radio') === 'CDMA')).toBe(false);
    expect(got(r)).toEqual(expected((c) => (c.radio === 'LTE' || c.radio === 'UMTS') && (c.mnc === 410 || c.mcc === 311)));
    expect(r.notes.join(' ')).toMatch(/CDMA cells are skipped/);
  });

  it('filters by technology alone without network codes', async () => {
    const r = await load({ generations: ['4G'], carriers: null });
    expect(calls.every((u) => u.searchParams.get('radio') === 'LTE' && !u.searchParams.has('mcc'))).toBe(true);
    expect(got(r)).toEqual(expected((c) => c.radio === 'LTE'));
  });

  it('filters by network alone: busy squares are queried per network code with every radio', async () => {
    const r = await load({ generations: null, carriers: [VERIZON] });
    const second = calls.filter((u) => u.searchParams.has('mcc'));
    expect(second.length).toBeGreaterThan(0);
    expect(second.every((u) => !u.searchParams.has('radio') && u.searchParams.get('mcc') === '311')).toBe(true);
    expect(got(r)).toEqual(expected((c) => c.mcc === 311));
  });

  it('answers a narrower filter from a complete earlier download without new requests', async () => {
    await load();
    calls = [];
    const r = await load({ generations: ['4G'], carriers: [ATT, VERIZON] });
    expect(calls.length).toBe(0);
    expect(got(r)).toEqual(expected((c) => c.radio === 'LTE' && (c.mnc === 410 || c.mcc === 311)));
  });

  it('reports unfinished squares when the request limit is reached', async () => {
    const r = await load({ generations: ['4G'], carriers: [ATT, VERIZON] }, tiles.length + 1);
    expect(calls.length).toBe(tiles.length + 1);
    expect(r.notes.join(' ')).toMatch(/Partial results: stopped at your limit of \d+ requests per search, with [1-9]\d* of \d+ map squares/);
  });
});

describe('carrier names', () => {
  it('folds the spellings of one brand together', () => {
    expect(carrierName(311, 480)).toBe('Verizon');
    expect(carrierName(310, 590)).toBe('Verizon'); // listed as "Verizon Wireless"
    expect(carrierName(310, 410)).toBe('AT&T');
    expect(carrierName(313, 30)).toBe('AT&T'); // listed as "AT&T Mobility"
    expect(carrierName(313, 100)).toBe('FirstNet (AT&T)');
  });
});
