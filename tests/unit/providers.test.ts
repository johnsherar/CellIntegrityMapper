import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadDemo } from '../../src/providers/demo';
import { fromApiCell, loadOpenCellId, tilesForCircle } from '../../src/providers/opencellid';
import { importCsv, parseTech, splitCsvLine } from '../../src/providers/csv';
import { parseOverpass } from '../../src/providers/osm';
import { bboxAreaM2, destination, distanceM } from '../../src/lib/geo';
import { analyzeLink } from '../../src/lib/link';

const DENVER = { lat: 39.7392, lon: -104.9903 };

describe('demo provider', () => {
  it('is deterministic and stays within the radius', () => {
    const a = loadDemo(DENVER, 3000);
    const b = loadDemo(DENVER, 3000);
    expect(a.towers.map((t) => t.id)).toEqual(b.towers.map((t) => t.id));
    expect(a.towers.length).toBeGreaterThan(3);
    for (const t of a.towers) expect(distanceM(DENVER, t)).toBeLessThanOrEqual(3000);
  });
  it('produces consistent towers for overlapping searches', () => {
    const a = loadDemo(DENVER, 4000);
    const shifted = destination(DENVER, 90, 1000);
    const b = loadDemo(shifted, 4000);
    const common = a.towers.filter((t) => distanceM(shifted, t) <= 4000 && !t.id.includes('near'));
    const ids = new Set(b.towers.map((t) => t.id));
    for (const t of common) expect(ids.has(t.id)).toBe(true);
  });
  it('fills cells with band, bandwidth, azimuth and fictional carriers', () => {
    const { towers } = loadDemo(DENVER, 5000);
    const cells = towers.flatMap((t) => t.cells);
    expect(cells.every((c) => c.mcc === 1 && c.carrier.endsWith('(demo)'))).toBe(true);
    expect(cells.every((c) => c.band && c.freqMHz && c.bandwidthMHz && c.rangeM > 0)).toBe(true);
    expect(new Set(cells.map((c) => c.tech)).size).toBeGreaterThanOrEqual(3);
    expect(cells.some((c) => typeof c.azimuth === 'number')).toBe(true);
  });
  it('always has a tower near the observer', () => {
    const { towers } = loadDemo({ lat: -33.86, lon: 151.21 }, 2000);
    expect(towers.some((t) => distanceM({ lat: -33.86, lon: 151.21 }, t) < 1500)).toBe(true);
  });
});

describe('OpenCelliD provider', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('tiles stay under 4 km² and cover the circle', () => {
    const tiles = tilesForCircle(DENVER, 2000);
    expect(tiles.length).toBeGreaterThan(3);
    for (const t of tiles) expect(bboxAreaM2(t)).toBeLessThan(4_000_000);
    expect(tiles[0].dist).toBe(0);
  });

  it('maps API records and skips NB-IoT', () => {
    expect(fromApiCell({ lat: 1, lon: 2, mcc: 310, mnc: 410, lac: 7, cellid: 99, range: 1500, samples: 3, radio: 'LTE' })).toMatchObject({
      tech: 'LTE',
      cid: 99,
      area: 7,
      rangeM: 1500,
    });
    expect(fromApiCell({ lat: 1, lon: 2, mcc: 310, mnc: 410, cellid: 99, radio: 'NBIOT' })).toBeNull();
  });

  it('pages through full tiles, respects the budget and reports bad keys', async () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
      key: (i: number) => [...store.keys()][i] ?? null,
      get length() {
        return store.size;
      },
    });
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      calls.push(url);
      const u = new URL(url);
      if (u.searchParams.get('key') === 'bad') {
        return new Response(JSON.stringify({ error: 'API Key not known', code: 2 }), { status: 401 });
      }
      const [s, w] = u.searchParams.get('BBOX')!.split(',').map(Number);
      const offset = Number(u.searchParams.get('offset'));
      const n = offset === 0 ? 50 : 10; // first page full → triggers a second page
      const cells = Array.from({ length: n }, (_, i) => ({
        lat: DENVER.lat + (i % 5) * 0.0005,
        lon: DENVER.lon + (offset / 50) * 0.0005,
        mcc: 310,
        mnc: 410,
        lac: 1,
        cellid: (Math.round(s * 1e4) * 1000 + Math.round(-w * 1e4)) * 256 + offset + i,
        range: 1000,
        samples: 2,
        radio: 'LTE',
      }));
      return new Response(JSON.stringify({ count: n, cells }), { status: 200 });
    });

    await expect(loadOpenCellId(DENVER, 500, 'bad', 10)).rejects.toThrow(/API key/);

    calls.length = 0;
    const r = await loadOpenCellId(DENVER, 500, 'good', 100);
    const tiles = tilesForCircle(DENVER, 500).length;
    expect(calls.length).toBe(tiles * 2);
    expect(r.towers.length).toBeGreaterThan(0);

    // Second identical search is served from cache.
    calls.length = 0;
    await loadOpenCellId(DENVER, 500, 'good', 100);
    expect(calls.length).toBe(0);

    // Budget limit produces a partial-results note.
    store.clear();
    const limited = await loadOpenCellId(DENVER, 500, 'good', 1);
    expect(limited.notes.join(' ')).toMatch(/Partial results/);
  });
});

describe('CSV import', () => {
  it('splits quoted fields', () => {
    expect(splitCsvLine('a,"b,c",d', ',')).toEqual(['a', 'b,c', 'd']);
    expect(splitCsvLine('"say ""hi""",2', ',')).toEqual(['say "hi"', '2']);
  });

  it('parses technology names', () => {
    expect(parseTech('5G NR')).toBe('NR');
    expect(parseTech('WCDMA')).toBe('UMTS');
    expect(parseTech('4G')).toBe('LTE');
    expect(parseTech('', 'n71')).toBe('NR');
    expect(parseTech('NBIOT')).toBeNull();
  });

  it('reads a surveyed table and groups rows into towers', async () => {
    const csv = [
      'site_id,operator,technology,band,bandwidth,azimuth,height,latitude,longitude',
      'A1,Acme,LTE,12,10,0,30,39.74,-104.99',
      'A1,Acme,5G,n71,20,120,30,39.74,-104.99',
      'A1,Acme,LTE,2,20000,240,30,39.74,-104.99',
      'B7,Zed Mobile,UMTS,5,5,,25,39.75,-104.98',
      'C9,Far Away,LTE,4,20,90,20,45.0,-100.0',
    ].join('\n');
    const r = await importCsv(new Blob([csv]), DENVER, 25);
    expect(r.format).toBe('surveyed');
    expect(r.rows).toBe(5);
    expect(r.kept).toBe(4);
    expect(r.towers).toHaveLength(2);
    const a1 = r.towers.find((t) => t.id === 'csv:site:A1')!;
    expect(a1.positionEstimated).toBe(false);
    expect(a1.cells.map((c) => c.band).sort()).toEqual(['B12', 'B2', 'n71']);
    expect(a1.cells.find((c) => c.band === 'B2')!.bandwidthMHz).toBe(20); // 20000 kHz → MHz
    const b7 = r.towers.find((t) => t.id === 'csv:site:B7')!;
    expect(b7.cells[0].azimuth).toBeNull();
    expect(b7.cells[0].band).toBe('UMTS B5');
  });

  it('reads a gzip-compressed, header-less OpenCelliD dump', async () => {
    const rows = [0, 120, 240].map((az, i) => {
      const p = destination(DENVER, az, 300);
      return `LTE,310,410,100,${4242 * 256 + i + 1},${10 + i},${p.lon.toFixed(5)},${p.lat.toFixed(5)},1200,15,1,1600000000,1700000000,0`;
    });
    rows.push('GSM,310,410,5,12345,0,-110,30,1000,1,1,1600000000,1700000000,0'); // far away
    const gz = await new Response(
      new Blob([rows.join('\n')]).stream().pipeThrough(new CompressionStream('gzip') as unknown as TransformStream<Uint8Array, Uint8Array>),
    ).blob();
    const file = Object.assign(gz, { name: '310.csv.gz' });
    const r = await importCsv(file, DENVER, 25);
    expect(r.format).toBe('opencellid');
    expect(r.kept).toBe(3);
    expect(r.towers).toHaveLength(1);
    expect(r.towers[0].positionEstimated).toBe(true);
    expect(distanceM(r.towers[0], DENVER)).toBeLessThan(20);
    expect(r.towers[0].cells[0].pci).toBeGreaterThanOrEqual(10);
  });

  it('rejects files without coordinates', async () => {
    await expect(importCsv(new Blob(['a,b\n1,2']), null, 25)).rejects.toThrow(/latitude/);
  });
});

describe('Overpass parsing', () => {
  it('reads nodes and way centres', () => {
    const s = parseOverpass({
      elements: [
        { type: 'node', id: 1, lat: 1, lon: 2, tags: { man_made: 'mast', operator: 'Acme', height: '45' } },
        { type: 'way', id: 2, center: { lat: 3, lon: 4 }, tags: { man_made: 'communications_tower' } },
        { type: 'node', id: 1, lat: 1, lon: 2 },
      ],
    });
    expect(s).toHaveLength(2);
    expect(s[0]).toMatchObject({ kind: 'Mast', operator: 'Acme', heightM: 45 });
    expect(s[1]).toMatchObject({ lat: 3, lon: 4, kind: 'Communications tower' });
  });
});

describe('link analysis', () => {
  const flat = Array.from({ length: 51 }, (_, i) => ({ distM: i * 100, elevM: 100 }));
  it('flat short path is clear', () => {
    const a = analyzeLink(flat, 10, 30, 1900);
    expect(a.status).toBe('clear');
    expect(a.elevationDeg).toBeGreaterThan(0);
    expect(a.rxAslM).toBe(110);
    expect(a.txAslM).toBe(130);
  });
  it('a ridge in the middle blocks the path', () => {
    const ridge = flat.map((p) => (p.distM === 2500 ? { ...p, elevM: 160 } : p));
    const a = analyzeLink(ridge, 10, 30, 1900);
    expect(a.status).toBe('blocked');
    expect(a.worstAtM).toBe(2500);
    expect(a.worstClearanceM).toBeLessThan(0);
  });
  it('a low hill only intrudes on the Fresnel zone', () => {
    const hill = flat.map((p) => (p.distM === 2500 ? { ...p, elevM: 115 } : p));
    expect(analyzeLink(hill, 10, 30, 700).status).toBe('fresnel');
  });
});
