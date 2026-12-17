// The service worker: the build step that writes dist/sw.js (scripts/build-sw.mjs), and
// the worker itself (src/service-worker.js), run against fake caches and a fake network.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildServiceWorker, TEMPLATE } from '../../scripts/build-sw.mjs';
import { FakeCacheStorage } from '../fakes/caches';
import { OFFLINE_CACHE } from '../../src/lib/offline';
import { TERRAIN_TILES, terrainTileUrl } from '../../src/providers/elevation';
import { dailyManifestUrl, dailyTileUrl } from '../../src/providers/daily';
import { mastManifestUrl, mastTileUrl } from '../../src/providers/osm';

const SCOPE = 'https://site.test/app/';
const at = (path) => new URL(path, SCOPE).href;
const DAILY = { base: at('ocid/') };
const MASTS = { base: at('osm/') };

const BUILD = {
  'index.html': '<!doctype html><title>Cell Mapper</title>',
  'assets/index-abc.js': 'console.log(1)',
  'assets/index-abc.js.map': '{}',
  'manifest.webmanifest': '{}',
  'places/us-zips.tsv': '80401\t39.7\t-105.2',
  'ocid/manifest.json': '{"version":"1"}',
  'osm/t/0/0.json': '[]',
  'sw.js': '// the last build’s worker',
};

const dirs = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  vi.useRealTimers();
});

/** Writes `files` to a new folder and builds the worker there. */
function built(files, template) {
  const dist = mkdtempSync(join(tmpdir(), 'cim-sw-'));
  dirs.push(dist);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dist, path)), { recursive: true });
    writeFileSync(join(dist, path), text);
  }
  const result = buildServiceWorker({ dist, template });
  return { ...result, source: readFileSync(join(dist, 'sw.js'), 'utf8') };
}

const HANG = Symbol('hang');

/** A network serving `files` (URL → text, or HANG for no answer); `net.on = false` cuts it off. */
function network(files = {}) {
  const net = async (req) => {
    const url = typeof req === 'string' ? req : req.url;
    net.asked.push(url);
    if (!net.on) throw new TypeError('Failed to fetch');
    const body = net.files[url];
    if (body === HANG) return new Promise(() => {});
    return body === undefined ? new Response('Not found', { status: 404 }) : new Response(body);
  };
  net.files = files;
  net.on = true;
  net.asked = [];
  return net;
}

/** Runs the worker's source with fake globals; the returned methods play the browser's part. */
function startWorker(source, net) {
  const listeners = {};
  const calls = { skipWaiting: 0, claim: 0 };
  const caches = new FakeCacheStorage(net);
  const self = {
    registration: { scope: SCOPE },
    addEventListener: (type, fn) => void (listeners[type] = fn),
    skipWaiting: async () => void calls.skipWaiting++,
    clients: { claim: async () => void calls.claim++ },
  };
  new Function('self', 'caches', 'fetch', source)(self, caches.asCacheStorage, net);
  const lifecycle = async (type) => {
    let done;
    listeners[type]({ waitUntil: (p) => void (done = p) });
    await done;
  };
  return {
    caches,
    calls,
    install: () => lifecycle('install'),
    activate: () => lifecycle('activate'),
    /** The worker's answer, or undefined when it leaves the request to the browser. */
    async fetch(request) {
      let answer;
      listeners.fetch({ request, respondWith: (p) => void (answer = p) });
      return answer === undefined ? undefined : await answer;
    },
  };
}

/** A worker installed from BUILD, with the network serving the same files. */
async function installed() {
  const b = built(BUILD);
  const files = { [at('./')]: BUILD['index.html'] };
  for (const path of b.precache.slice(1)) files[at(path)] = BUILD[path];
  const net = network(files);
  const w = startWorker(b.source, net);
  await w.install();
  await w.activate();
  net.asked.length = 0;
  return { ...w, net, version: b.version };
}

// Requests as the browser makes them. Node cannot construct navigations, so pages are plain objects.
const page = (path) => ({ url: at(path), method: 'GET', mode: 'navigate' });
const text = async (res) => (res ? `${res.status} ${await res.text()}` : 'left alone');
const day = (version) => ({ version });

describe('scripts/build-sw.mjs', () => {
  it('keeps every file of the build but the worker, source maps and the daily data', () => {
    const b = built(BUILD);
    expect(b.precache).toEqual(['./', 'assets/index-abc.js', 'index.html', 'manifest.webmanifest', 'places/us-zips.tsv']);
    expect(b.version).toMatch(/^[0-9a-f]{12}$/);
    expect(b.source).toContain(`const VERSION = "${b.version}";`);
    expect(b.source).toContain(`const PRECACHE = ${JSON.stringify(b.precache)};`);
    expect(b.source).not.toMatch(/__VERSION__|__PRECACHE__/);
  });

  it('names each build by what is in it', () => {
    const { version } = built(BUILD);
    expect(built(BUILD).version).toBe(version);
    expect(built({ ...BUILD, 'assets/index-abc.js': 'console.log(2)' }).version).not.toBe(version);
    expect(built({ ...BUILD, 'icons/icon-192.png': 'png' }).version).not.toBe(version);
    // Data the workflow adds later, and the old worker, do not make a new build.
    expect(built({ ...BUILD, 'ocid/manifest.json': '{"version":"2"}', 'sw.js': '' }).version).toBe(version);
  });

  it('refuses a folder with no app in it, and a template with no place for the list', () => {
    expect(() => built({ 'assets/index-abc.js': 'x' })).toThrow(/has no index\.html/);
    expect(() => built(BUILD, 'self.addEventListener("fetch", () => {});')).toThrow(/no place for the version or file list/);
  });

  it('uses the same saved-area storage and terrain address as the app', () => {
    const template = readFileSync(TEMPLATE, 'utf8');
    expect(template).toContain(`const OFFLINE = '${OFFLINE_CACHE}';`);
    expect(template).toContain(`const TERRAIN = '${TERRAIN_TILES}/';`);
  });
});

describe('the service worker', () => {
  it('keeps the build when installed, and drops older builds when it takes over', async () => {
    const b = built(BUILD);
    const files = { [at('./')]: 'page' };
    for (const path of b.precache.slice(1)) files[at(path)] = BUILD[path];
    const w = startWorker(b.source, network(files));
    await w.caches.open('cim-shell-0123456789ab');
    await (await w.caches.open(OFFLINE_CACHE)).put(at('ocid/manifest.json'), new Response('{}'));

    await w.install();
    const shell = await w.caches.open(`cim-shell-${b.version}`);
    expect([...shell.entries.keys()]).toEqual(b.precache.map(at));
    expect(w.calls.skipWaiting).toBe(1);

    await w.activate();
    expect(await w.caches.keys()).toEqual([OFFLINE_CACHE, `cim-shell-${b.version}`]);
    expect(w.calls.claim).toBe(1);
  });

  it('fails to install, keeping nothing, when a file of the build is missing', async () => {
    const b = built(BUILD);
    const w = startWorker(b.source, network({ [at('index.html')]: 'page' }));
    await expect(w.install()).rejects.toThrow(/answered 404/);
    expect([...(await w.caches.open(`cim-shell-${b.version}`)).entries.keys()]).toEqual([]);
  });

  it('serves pages from the network when it answers, else the copy it keeps', async () => {
    const w = await installed();
    w.net.files[at('./')] = 'a newer page';
    expect(await text(await w.fetch(page('./')))).toBe('200 a newer page');

    w.net.on = false;
    expect(await text(await w.fetch(page('./')))).toBe(`200 ${BUILD['index.html']}`);
    expect(await text(await w.fetch(page('index.html?lat=40')))).toBe(`200 ${BUILD['index.html']}`);
  });

  it('stops waiting for a slow network after four seconds', async () => {
    const w = await installed();
    vi.useFakeTimers();
    w.net.files[at('./')] = HANG;
    const answer = w.fetch(page('./'));
    await vi.advanceTimersByTimeAsync(3900);
    let settled = false;
    void answer.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(100);
    expect(await text(await answer)).toBe(`200 ${BUILD['index.html']}`);
  });

  it('serves the app’s own files from the copy it keeps, without asking the network', async () => {
    const w = await installed();
    w.net.on = false;
    expect(await text(await w.fetch(new Request(at('assets/index-abc.js'))))).toBe('200 console.log(1)');
    expect(await text(await w.fetch(new Request(at('places/us-zips.tsv'))))).toBe(`200 ${BUILD['places/us-zips.tsv']}`);
    expect(w.net.asked).toEqual([]);
    // A file it does not keep goes to the network.
    await expect(w.fetch(new Request(at('assets/other.js')))).rejects.toThrow('Failed to fetch');
  });

  it('serves tiles of saved areas without asking the network, and any saved version when offline', async () => {
    const w = await installed();
    const saved = await w.caches.open(OFFLINE_CACHE);
    const v1 = dailyTileUrl(day('20261216T120000Z'), { row: 159, col: -420 }, DAILY);
    const v2 = dailyTileUrl(day('20261217T120000Z'), { row: 159, col: -420 }, DAILY);
    const mast = mastTileUrl(day('20261210T000000Z'), '159/-420', MASTS);
    const terrain = terrainTileUrl(853, 1554, 12);
    for (const url of [v1, mast, terrain]) await saved.put(url, new Response(`saved ${url}`));

    // The very file saved: no request.
    for (const url of [v1, mast, terrain]) expect(await text(await w.fetch(new Request(url)))).toBe(`200 saved ${url}`);
    expect(w.net.asked).toEqual([]);

    // A newer build of a saved tile comes from the network while there is one...
    w.net.files[v2] = 'fresh';
    expect(await text(await w.fetch(new Request(v2)))).toBe('200 fresh');
    // ...and without one, the saved version is better than nothing.
    w.net.on = false;
    expect(await text(await w.fetch(new Request(v2)))).toBe(`200 saved ${v1}`);
    // A tile that was never saved fails as the network does.
    await expect(w.fetch(new Request(dailyTileUrl(day('1'), { row: 1, col: 1 }, DAILY)))).rejects.toThrow('Failed to fetch');
  });

  it('asks the network for the manifests first, and falls back on the saved copies', async () => {
    const w = await installed();
    const saved = await w.caches.open(OFFLINE_CACHE);
    await saved.put(dailyManifestUrl(DAILY), new Response('saved daily'));
    await saved.put(mastManifestUrl(MASTS), new Response('saved masts'));
    w.net.files[dailyManifestUrl(DAILY)] = 'new daily';
    expect(await text(await w.fetch(new Request(dailyManifestUrl(DAILY))))).toBe('200 new daily');

    w.net.on = false;
    expect(await text(await w.fetch(new Request(dailyManifestUrl(DAILY))))).toBe('200 saved daily');
    expect(await text(await w.fetch(new Request(`${mastManifestUrl(MASTS)}?t=1`)))).toBe('200 saved masts');
  });

  it('gives up on a slow manifest after six seconds, for the saved copy', async () => {
    const w = await installed();
    await (await w.caches.open(OFFLINE_CACHE)).put(dailyManifestUrl(DAILY), new Response('saved daily'));
    vi.useFakeTimers();
    w.net.files[dailyManifestUrl(DAILY)] = HANG;
    const answer = w.fetch(new Request(dailyManifestUrl(DAILY)));
    await vi.advanceTimersByTimeAsync(6000);
    expect(await text(await answer)).toBe('200 saved daily');
  });

  it('leaves everything else to the browser', async () => {
    const w = await installed();
    for (const url of [
      'https://tile.openstreetmap.org/12/853/1554.png',
      'https://nominatim.openstreetmap.org/search?q=Golden',
      'https://opencellid.org/cell/getInArea?BBOX=1,2,3,4',
      at('ocid/files.json'),
      'https://other.site.test/app/index.html',
    ]) {
      expect(await text(await w.fetch(new Request(url))), url).toBe('left alone');
    }
    expect(await text(await w.fetch(new Request(at('ocid/manifest.json'), { method: 'POST', body: 'x' })))).toBe('left alone');
    expect(w.net.asked).toEqual([]);
  });
});
