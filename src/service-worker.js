// The app's service worker: it keeps the app itself, so it opens with no signal, and
// serves the data of saved offline areas when the network cannot (src/lib/offline.ts
// saves them). scripts/build-sw.mjs copies this file to dist/sw.js after each build,
// filling in the build's version and the files to keep.
//
// - Pages: from the network when it answers within a few seconds, else this build's copy.
// - The app's own files: this build's copy (they carry a hash in their names).
// - Daily cell tiles, mast tiles and terrain tiles: a saved copy of that very file if
//   there is one (they never change), else the network, else any saved copy.
// - The daily and mast manifests: the network, else the saved copy.
// Everything else (map tiles, address search, APIs) goes straight to the network.

const VERSION = '__VERSION__';
const PRECACHE = __PRECACHE__;
const SHELL = `cim-shell-${VERSION}`;
/** Saved offline areas; shared with the app, and never cleared here. */
const OFFLINE = 'cim-offline-v1';
/** Terrain tiles (src/providers/elevation.ts, TERRAIN_TILES). */
const TERRAIN = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/';
const PAGE_TIMEOUT_MS = 4000;
// Servers mark answers "Vary: Origin" or "Vary: Accept-Encoding"; a saved copy serves either way.
const ANY = { ignoreVary: true };
const ANY_VERSION = { ignoreVary: true, ignoreSearch: true };
const MANIFEST_TIMEOUT_MS = 6000;

const scope = () => self.registration.scope;

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL);
      // Fresh copies: the HTTP cache could hold a file from another build.
      await cache.addAll(PRECACHE.map((path) => new Request(new URL(path, scope()), { cache: 'reload' })));
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (key.startsWith('cim-shell-') && key !== SHELL) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

/** What a request is to this worker: 'page', 'shell', 'manifest', 'tile', or null to leave alone. */
function kind(request) {
  if (request.method !== 'GET') return null;
  const url = new URL(request.url);
  if (url.href.startsWith(TERRAIN)) return 'tile';
  if (!url.href.startsWith(scope())) return null;
  if (request.mode === 'navigate') return 'page';
  const path = url.pathname.slice(new URL(scope()).pathname.length);
  if (path === 'ocid/manifest.json' || path === 'osm/manifest.json') return 'manifest';
  if (path.startsWith('ocid/t/') || path.startsWith('osm/t/')) return 'tile';
  if (path.startsWith('ocid/') || path.startsWith('osm/')) return null;
  return 'shell';
}

/** The network's answer, or a rejection after `ms`. */
function fetchWithin(request, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timed out')), ms);
    fetch(request).then(
      (res) => {
        clearTimeout(timer);
        resolve(res);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

async function page(request) {
  try {
    return await fetchWithin(request, PAGE_TIMEOUT_MS);
  } catch (err) {
    const shell = await caches.open(SHELL);
    const copy = (await shell.match(request, ANY_VERSION)) ?? (await shell.match(new URL('./', scope()).href, ANY)) ?? (await shell.match(new URL('index.html', scope()).href, ANY));
    if (copy) return copy;
    throw err;
  }
}

async function shell(request) {
  const copy = await (await caches.open(SHELL)).match(request, ANY);
  return copy ?? fetch(request);
}

async function manifest(request) {
  try {
    return await fetchWithin(request, MANIFEST_TIMEOUT_MS);
  } catch (err) {
    const copy = await (await caches.open(OFFLINE)).match(request, ANY_VERSION);
    if (copy) return copy;
    throw err;
  }
}

async function tile(request) {
  const offline = await caches.open(OFFLINE);
  const same = await offline.match(request, ANY);
  if (same) return same;
  try {
    return await fetch(request);
  } catch (err) {
    // Offline with an older copy of the tile (another day's version): better than none.
    const older = await offline.match(request, ANY_VERSION);
    if (older) return older;
    throw err;
  }
}

self.addEventListener('fetch', (event) => {
  const k = kind(event.request);
  if (k === 'page') event.respondWith(page(event.request));
  else if (k === 'shell') event.respondWith(shell(event.request));
  else if (k === 'manifest') event.respondWith(manifest(event.request));
  else if (k === 'tile') event.respondWith(tile(event.request));
});

self.addEventListener('message', (event) => {
  if (event.data === 'version') event.source?.postMessage({ version: VERSION });
});
