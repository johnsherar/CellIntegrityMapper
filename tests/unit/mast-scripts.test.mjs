// Tests for the weekly mast scripts (plain JS: they run in Node during the GitHub workflow)
// and the app's loading of their tiles.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { downloadMasts, mastQuery, slimElement, US_BOXES } from '../../scripts/download-masts.mjs';
import { buildMastTiles, TILE_DEG } from '../../scripts/build-mast-tiles.mjs';
import { loadStructures, overpassQuery, parseOverpass, resetMastCache } from '../../src/providers/osm';
import { packKeyOf, tileLines } from '../../src/lib/packs';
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

/** A fake Overpass: `answer(url, box)` for queries; status pages say a slot is free unless `status` says otherwise. */
function overpass(answer, { status = () => 'Rate limit: 2\n2 slots available now.\n' } = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    if (url.endsWith('/status')) {
      calls.push(`status ${new URL(url).host}`);
      return new Response(status(url));
    }
    expect(init.method).toBe('POST');
    const box = new URLSearchParams(init.body).get('data').match(/bbox:([^\]]+)/)[1];
    calls.push(`${new URL(url).host} ${box}`);
    return answer(url, box);
  };
  return { calls, fetchImpl, queries: () => calls.filter((c) => !c.startsWith('status')) };
}

/** Timers that pass at once, on a fake clock. */
function fakeTime() {
  let t = 0;
  const slept = [];
  return {
    slept,
    sleep: async (ms) => {
      slept.push(ms);
      t += ms;
    },
    clock: () => t,
  };
}

const OSM3S_ERROR = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Strict//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-strict.dtd">
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="en" lang="en">
<head>
  <meta http-equiv="content-type" content="text/html; charset=utf-8" lang="en"/>
  <title>OSM3S Response</title>
</head>
<body>

<p>The data included in this document is from www.openstreetmap.org. The data is made available under ODbL.</p>
<p><strong style="color:#FF0000">Error</strong>: runtime error: open64: 0 Success /osm3s_osm_base Dispatcher_Client::request_read_and_idx::rate_limited. Please check /api/status for the quota of your IP address. </p>

</body>
</html>
`;

const BOX_A = [39, -106, 40, -104];
const BOX_B = [40, -106, 41, -104];
const BOX_C = [41, -106, 42, -104];
const RUN = new Date('2026-12-14T04:00:00Z');
const readOut = (dir) => JSON.parse(readFileSync(join(dir, 'masts.json'), 'utf8'));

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

  it('downloads every box, one query at a time with a pause between', async () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'masts.json'), '{"downloaded":"2026-12-01","elements":[]}'); // an older format: started afresh
    const time = fakeTime();
    const o = overpass((url, box) => json({ elements: box.startsWith('39') ? ELEMENTS : [ELEMENTS[0]] }));
    const onChange = vi.fn();
    const r = await downloadMasts({ dir, boxes: [BOX_A, BOX_B], fetchImpl: o.fetchImpl, now: RUN, onChange, ...time });
    expect(r).toMatchObject({ changed: true, downloaded: 2, failed: 0, waiting: 0, upToDate: 0, covered: 2, masts: 2 });
    expect(o.queries()).toEqual([`overpass-api.de ${BOX_A}`, `overpass-api.de ${BOX_B}`]);
    expect(time.slept).toEqual([5000]);
    expect(onChange).toHaveBeenCalledTimes(1);
    const out = readOut(dir);
    expect(out.format).toBe(2);
    expect(out.boxes.map((b) => [b.box, b.downloaded, b.elements.map((e) => e.id)])).toEqual([
      [BOX_A, RUN.toISOString(), [1, 2]],
      [BOX_B, RUN.toISOString(), [1]],
    ]);
  });

  it('waits for a free query slot, and tries the other server, then both again, when busy', async () => {
    const dir = tempDir();
    const time = fakeTime();
    let busy = 2;
    const status = (url) =>
      url.includes('overpass-api.de')
        ? 'Rate limit: 2\nSlot available after: 2026-12-14T04:00:20Z, in 20 seconds.\nSlot available after: 2026-12-14T04:00:45Z, in 45 seconds.\n'
        : '<html>Not a status page</html>';
    const o = overpass(() => (busy-- > 0 ? new Response('<html>Too many requests</html>', { status: 429 }) : json({ elements: ELEMENTS })), { status });
    const logs = [];
    const r = await downloadMasts({ dir, boxes: [BOX_A], fetchImpl: o.fetchImpl, now: RUN, log: (s) => logs.push(s), ...time });
    expect(r).toMatchObject({ downloaded: 1, failed: 0, masts: 2 });
    expect(o.queries()).toEqual([`overpass-api.de ${BOX_A}`, `overpass.private.coffee ${BOX_A}`, `overpass-api.de ${BOX_A}`]);
    // The slot on overpass-api.de, then the pause before trying both servers again.
    expect(time.slept).toEqual([20_000, 30_000, 20_000]);
    expect(logs).toContain('  overpass-api.de: busy: too many requests (HTTP 429)');
    expect(logs).toContain('  waiting 20 s for a free query slot on overpass-api.de');
  });

  it('a box that fails keeps its previous masts and says why, and the run goes on', async () => {
    const dir = tempDir();
    // BOX_A was downloaded eight days ago, BOX_B never.
    const old = { box: BOX_A, downloaded: '2026-12-06T04:00:00.000Z', elements: [slimElement(ELEMENTS[1])] };
    writeFileSync(join(dir, 'masts.json'), JSON.stringify({ format: 2, boxes: [old] }));
    const o = overpass((url, box) => {
      if (box.startsWith('40')) return json({ elements: [ELEMENTS[0]] });
      // A query that runs out of time still answers 200, with a remark.
      if (url.includes('overpass-api.de')) return json({ elements: [], remark: 'runtime error: Query timed out in "query" at line 3 after 181 seconds.' });
      // Some errors come as an HTML page, opening with the same title and licence every time.
      return new Response(OSM3S_ERROR, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    });
    const logs = [];
    const r = await downloadMasts({ dir, boxes: [BOX_A, BOX_B], fetchImpl: o.fetchImpl, now: RUN, log: (s) => logs.push(s), ...fakeTime() });
    expect(r).toMatchObject({ changed: true, downloaded: 1, failed: 1, waiting: 0, covered: 2, masts: 2 });
    // The box never downloaded goes first; the failing one is asked of both servers, three times.
    expect(o.queries()[0]).toBe(`overpass-api.de ${BOX_B}`);
    expect(o.queries().filter((q) => q.endsWith(String(BOX_A)))).toHaveLength(6);
    expect(r.errors).toEqual([
      '[39, -106, 40, -104] overpass.private.coffee: the answer was not JSON (text/html; charset=utf-8): Error : runtime error: open64: 0 Success /osm3s_osm_base Dispatcher_Client::request_read_and_idx::rate_limited. Please check /api/status for the quota of your IP address.',
    ]);
    expect(logs).toContain('Box 1 of 2 [40, -106, 41, -104]: 1 mast, from overpass-api.de');
    expect(logs).toContain('  overpass-api.de: runtime error: Query timed out in "query" at line 3 after 181 seconds.');
    expect(logs).toContain('Box 2 of 2 [39, -106, 40, -104]: failed; it keeps its previous masts');
    expect(readOut(dir).boxes).toEqual([old, { box: BOX_B, downloaded: RUN.toISOString(), elements: [slimElement(ELEMENTS[0])] }]);
    expect(existsSync(join(dir, '.masts.json.part'))).toBe(false);
  });

  it('stops after two boxes in a row fail, leaving the rest for the next run', async () => {
    const dir = tempDir();
    const o = overpass(() => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
    });
    const logs = [];
    const onChange = vi.fn();
    const r = await downloadMasts({ dir, boxes: [BOX_A, BOX_B, BOX_C], fetchImpl: o.fetchImpl, now: RUN, log: (s) => logs.push(s), onChange, ...fakeTime() });
    expect(r).toMatchObject({ changed: false, downloaded: 0, failed: 2, waiting: 1, covered: 0, masts: 0 });
    expect(o.queries()).toHaveLength(12); // 2 boxes × 2 servers × 3 tries
    expect(r.errors[0]).toContain('unreachable (ECONNRESET)');
    expect(logs.at(-1)).toBe('Stopping after 2 boxes in a row failed; 1 box left for the next run.');
    expect(onChange).not.toHaveBeenCalled();
    expect(existsSync(join(dir, 'masts.json'))).toBe(false);
  });

  it('leaves boxes under six days old alone, and drops boxes no longer in the list', async () => {
    const dir = tempDir();
    const fresh = { box: BOX_A, downloaded: '2026-12-09T04:00:00.000Z', elements: [] };
    const gone = { box: [1, 2, 3, 4], downloaded: '2026-12-01T04:00:00.000Z', elements: [] };
    writeFileSync(join(dir, 'masts.json'), JSON.stringify({ format: 2, boxes: [fresh, gone] }));
    const o = overpass(() => json({ elements: [] }));
    const r = await downloadMasts({ dir, boxes: [BOX_A], fetchImpl: o.fetchImpl, now: RUN, ...fakeTime() });
    expect(o.calls).toEqual([]);
    expect(r).toMatchObject({ changed: true, downloaded: 0, upToDate: 1, covered: 1 });
    expect(readOut(dir).boxes).toEqual([fresh]);

    // Nothing left to do: nothing changes.
    const again = await downloadMasts({ dir, boxes: [BOX_A], fetchImpl: o.fetchImpl, now: RUN, ...fakeTime() });
    expect(again).toMatchObject({ changed: false, downloaded: 0, upToDate: 1 });
  });

  it('starts no box once its time is up', async () => {
    const dir = tempDir();
    const o = overpass(() => json({ elements: [ELEMENTS[0]] }));
    const logs = [];
    const r = await downloadMasts({ dir, boxes: [BOX_A, BOX_B, BOX_C], fetchImpl: o.fetchImpl, now: RUN, budgetMs: 4000, log: (s) => logs.push(s), ...fakeTime() });
    expect(r).toMatchObject({ downloaded: 2, waiting: 1, covered: 2 });
    expect(logs.at(-1)).toBe('Out of time; 1 box left for the next run.');
    expect(readOut(dir).boxes.map((b) => b.box)).toEqual([BOX_A, BOX_B]);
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
    const masts = ELEMENTS.map(slimElement).filter(Boolean);
    const raw = {
      format: 2,
      boxes: [
        { box: [24, -125, 50, -65], downloaded: '2026-12-14T04:00:00.000Z', elements: masts },
        // Downloaded on an earlier run, and sharing a mast with the first box.
        { box: [50, -125, 51, -65], downloaded: '2026-12-10T04:00:00.000Z', elements: [masts[0]] },
      ],
    };
    writeFileSync(join(dir, 'masts.json'), JSON.stringify(raw));
    const out = join(dir, 'osm');
    const m = buildMastTiles({ input: join(dir, 'masts.json'), outDir: out, now: new Date('2026-12-14T05:00:00Z') });
    return { out, m };
  }

  it('cuts the masts into tiles with a manifest', () => {
    const { out, m } = build();
    const key = (p) => `${Math.floor(p.lat / TILE_DEG)}/${Math.floor(p.lon / TILE_DEG)}`;
    expect(m).toMatchObject({
      format: 1,
      // The newest download, so the same masts keep the same tile URLs.
      version: '20261214T040000Z',
      downloaded: '2026-12-10T04:00:00.000Z',
      updated: '2026-12-14T04:00:00.000Z',
      boxes: [
        [24, -125, 50, -65],
        [50, -125, 51, -65],
      ],
      masts: 2,
      tiles: { [key(near)]: 1, [key(far)]: 1 },
    });
    expect(JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8'))).toEqual(m);
    expect(readFileSync(join(out, 'README.txt'), 'utf8')).toContain('OpenStreetMap contributors');
    const [row, col] = key(near).split('/');
    const tile = JSON.parse(readFileSync(join(out, 't', row, `${col}.json`), 'utf8'));
    expect(tile.elements[0]).toMatchObject({ type: 'node', id: 1 });

    // The packs hold the same masts, for keeping them all on a phone.
    for (const p of [near, far]) {
      const [hash, bytes] = m.packs.files[packKeyOf(key(p), m.packs.side)];
      const pack = readFileSync(join(out, 'p', `${packKeyOf(key(p), m.packs.side)}.${hash}.gz`));
      expect(pack).toHaveLength(bytes);
      const packed = parseOverpass({ elements: JSON.parse(tileLines(gunzipSync(pack).toString(), key(p))) });
      const [r, c] = key(p).split('/');
      const tiled = parseOverpass(JSON.parse(readFileSync(join(out, 't', r, `${c}.json`), 'utf8')));
      const metre = (s) => ({ ...s, lat: Number(s.lat.toFixed(5)), lon: Number(s.lon.toFixed(5)) });
      expect(packed.map(metre)).toEqual(tiled.map(metre));
      expect(packed).toHaveLength(1);
    }
  });

  it('refuses a download with no boxes', () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'masts.json'), JSON.stringify({ format: 2, boxes: [] }));
    expect(() => buildMastTiles({ input: join(dir, 'masts.json'), outDir: join(dir, 'osm') })).toThrow(/no downloaded boxes/);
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
