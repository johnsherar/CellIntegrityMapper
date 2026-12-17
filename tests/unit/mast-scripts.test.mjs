// Tests for the weekly mast scripts (plain JS: they run in Node during the GitHub workflow)
// and the app's loading of their tiles.
import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { downloadMasts, ENDPOINTS, mastQuery, slimElement, US_BOXES } from '../../scripts/download-masts.mjs';
import { buildMastTiles, TILE_DEG } from '../../scripts/build-mast-tiles.mjs';
import { loadStructures, overpassQuery, resetMastCache } from '../../src/providers/osm';
import { destination } from '../../src/lib/geo';

const dirs = [];
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), 'masts-test-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true });
  resetMastCache();
});

const DENVER = { lat: 39.7392, lon: -104.9903 };
const near = destination(DENVER, 45, 2000);
const far = destination(DENVER, 0, 40_000);
const ELEMENTS = [
  { type: 'node', id: 1, lat: near.lat, lon: near.lon, tags: { man_made: 'mast', 'tower:type': 'communication', operator: 'Acme Towers', height: '45', source: 'survey' } },
  { type: 'way', id: 2, center: far, tags: { man_made: 'communications_tower', name: 'Far Tower' } },
  { type: 'relation', id: 3, tags: { man_made: 'mast' } }, // no position: dropped
];

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('download-masts', () => {
  it('asks for the same features as the app', () => {
    const filters = (q) => q.split('\n').filter((l) => l.trim().startsWith('nwr[')).map((l) => l.trim().replace(/\(around:[^)]*\)/, ''));
    expect(filters(mastQuery([39, -105, 40, -104]))).toEqual(filters(overpassQuery(DENVER, 1000)));
    expect(filters(mastQuery([39, -105, 40, -104]))).toHaveLength(3);
  });

  it('covers the US, its territories and nothing twice', () => {
    const inside = (p) => US_BOXES.filter(([s, w, n, e]) => p.lat >= s && p.lat <= n && p.lon >= w && p.lon <= e).length;
    for (const p of [DENVER, { lat: 61.2, lon: -149.9 }, { lat: 21.3, lon: -157.86 }, { lat: 18.4, lon: -66.06 }, { lat: 25.76, lon: -80.19 }, { lat: 47.6, lon: -122.33 }]) {
      expect(inside(p), JSON.stringify(p)).toBe(1);
    }
  });

  it('keeps positions and the tags the app reads', () => {
    expect(slimElement(ELEMENTS[0])).toEqual({
      type: 'node',
      id: 1,
      lat: Math.round(near.lat * 1e6) / 1e6,
      lon: Math.round(near.lon * 1e6) / 1e6,
      tags: { man_made: 'mast', operator: 'Acme Towers', height: '45' },
    });
    expect(slimElement(ELEMENTS[1])).toMatchObject({ lat: Math.round(far.lat * 1e6) / 1e6, tags: { name: 'Far Tower' } });
    expect(slimElement(ELEMENTS[2])).toBeNull();
  });

  it('downloads every box, one at a time, waiting out busy servers', async () => {
    const dir = tempDir();
    const calls = [];
    let busy = 1;
    const fetchImpl = async (url, init) => {
      calls.push(url);
      expect(init.method).toBe('POST');
      if (busy-- > 0) return new Response('', { status: 429 });
      const box = new URLSearchParams(init.body).get('data').match(/bbox:([^\]]+)/)[1];
      // The same mast comes back for both boxes: it is kept once.
      return json({ elements: box.startsWith('39') ? ELEMENTS : [ELEMENTS[0]] });
    };
    const boxes = [
      [39, -106, 40, -104],
      [40, -106, 41, -104],
    ];
    const r = await downloadMasts({ dir, boxes, fetchImpl, pauseMs: 0, retryDelayMs: 0, now: new Date('2026-12-14T04:00:00Z') });
    expect(r.count).toBe(2);
    expect(calls).toEqual([ENDPOINTS[0], ENDPOINTS[0], ENDPOINTS[0]]);
    const out = JSON.parse(readFileSync(join(dir, 'masts.json'), 'utf8'));
    expect(out).toMatchObject({ downloaded: '2026-12-14T04:00:00.000Z', boxes });
    expect(out.elements.map((e) => e.id)).toEqual([1, 2]);
  });

  it('moves to the next server after an error, and keeps the old file when all fail', async () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'masts.json'), '{"old":true}');
    const calls = [];
    // A timed-out query still answers 200, with a remark.
    const fetchImpl = async (url) => {
      calls.push(url);
      if (url === ENDPOINTS[0]) return json({ elements: [], remark: 'runtime error: Query timed out in "query" at line 3 after 301 seconds.' });
      throw new TypeError('fetch failed');
    };
    await expect(downloadMasts({ dir, boxes: [[39, -106, 40, -104]], fetchImpl, pauseMs: 0, retryDelayMs: 0 })).rejects.toThrow(/fetch failed/);
    expect(calls).toEqual(ENDPOINTS);
    expect(readFileSync(join(dir, 'masts.json'), 'utf8')).toBe('{"old":true}');
    expect(existsSync(join(dir, '.masts.json.part'))).toBe(false);
  });
});

/** A site serving the tiles in `dir` the way GitHub Pages would. */
function siteFetch(dir, calls = []) {
  return async (input) => {
    const url = String(input);
    calls.push(url);
    if (url.includes('overpass')) return json({ elements: [{ type: 'node', id: 9, lat: 51.5, lon: -0.12, tags: { man_made: 'mast' } }] });
    const path = join(dir, url.replace('https://site.test/osm/', '').replace(/\?.*$/, ''));
    return existsSync(path) ? new Response(readFileSync(path)) : new Response('Not found', { status: 404 });
  };
}

describe('build-mast-tiles and the app', () => {
  function build() {
    const dir = tempDir();
    const raw = { downloaded: '2026-12-14T04:00:00.000Z', boxes: [[24, -125, 50, -65]], elements: ELEMENTS.map(slimElement).filter(Boolean) };
    writeFileSync(join(dir, 'masts.json'), JSON.stringify(raw));
    const out = join(dir, 'osm');
    const m = buildMastTiles({ input: join(dir, 'masts.json'), outDir: out, now: new Date('2026-12-14T05:00:00Z') });
    return { out, m };
  }

  it('cuts the masts into tiles with a manifest', () => {
    const { out, m } = build();
    const key = (p) => `${Math.floor(p.lat / TILE_DEG)}/${Math.floor(p.lon / TILE_DEG)}`;
    expect(m).toMatchObject({ format: 1, version: '20261214T050000Z', masts: 2, tiles: { [key(near)]: 1, [key(far)]: 1 } });
    expect(JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8'))).toEqual(m);
    expect(readFileSync(join(out, 'README.txt'), 'utf8')).toContain('OpenStreetMap contributors');
    const [row, col] = key(near).split('/');
    const tile = JSON.parse(readFileSync(join(out, 't', row, `${col}.json`), 'utf8'));
    expect(tile.elements[0]).toMatchObject({ type: 'node', id: 1 });
  });

  it('the app reads masts from the tiles where they cover it, with no Overpass request', async () => {
    const { out } = build();
    const calls = [];
    const opts = { base: 'https://site.test/osm/', fetchImpl: siteFetch(out, calls) };
    const s = await loadStructures(DENVER, 5000, undefined, opts);
    expect(s).toEqual([expect.objectContaining({ id: 'osm:node/1', kind: 'Mast', operator: 'Acme Towers', heightM: 45 })]);
    expect(await loadStructures(DENVER, 50_000, undefined, opts)).toHaveLength(2);
    expect(calls.some((c) => c.includes('overpass'))).toBe(false);

    // Outside the boxes the download covered, it asks Overpass.
    const london = await loadStructures({ lat: 51.5, lon: -0.12 }, 5000, undefined, opts);
    expect(london).toEqual([expect.objectContaining({ id: 'osm:node/9' })]);
    expect(calls.filter((c) => c.includes('overpass'))).toHaveLength(1);
  });

  it('asks Overpass when the site has no tiles, and checks again after being offline', async () => {
    const calls = [];
    const empty = tempDir();
    const s = await loadStructures(DENVER, 5000, undefined, { base: 'https://site.test/osm/', fetchImpl: siteFetch(empty, calls) });
    expect(s.map((x) => x.id)).toEqual(['osm:node/9']);
    resetMastCache();

    let online = false;
    const { out } = build();
    const site = siteFetch(out, calls);
    const fetchImpl = async (url, init) => {
      if (!online && !String(url).includes('overpass')) throw new TypeError('Failed to fetch');
      return site(url, init);
    };
    const opts = { base: 'https://site.test/osm/', fetchImpl };
    await loadStructures(DENVER, 5000, undefined, opts); // manifest unreachable: Overpass
    online = true;
    expect((await loadStructures(DENVER, 5000, undefined, opts)).map((x) => x.id)).toEqual(['osm:node/1']);
  });
});
