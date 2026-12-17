// Downloads the communication masts and towers mapped in OpenStreetMap, from the Overpass
// API, for the weekly mast job in .github/workflows/deploy-pages.yml. It asks for the
// same features as the app's own search (src/providers/osm.ts), box by box over the US
// and its territories, one query at a time with a pause between, as the public Overpass
// servers ask of automated users.
//
// Usage: node scripts/download-masts.mjs <dir>
//
// Writes <dir>/masts.json: { downloaded, boxes, elements }, keeping only the tags the app
// reads. A failed run leaves the previous file in place.
//
// Exit codes: 0 when every box downloaded, 1 otherwise. In GitHub Actions the step
// outputs `downloaded` (true/false). Data © OpenStreetMap contributors, ODbL 1.0.
import { appendFileSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const ENDPOINTS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];

/** `rows` × `cols` boxes [south, west, north, east] covering a rectangle. */
function grid(south, north, west, east, rows, cols) {
  const out = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const s = south + ((north - south) * r) / rows;
      const w = west + ((east - west) * c) / cols;
      out.push([s, w, south + ((north - south) * (r + 1)) / rows, west + ((east - west) * (c + 1)) / cols].map((v) => Math.round(v * 100) / 100));
    }
  }
  return out;
}

/** Boxes [south, west, north, east] to download: the US with a margin over its borders. */
export const US_BOXES = [
  ...grid(24, 50, -125, -65, 3, 8), // contiguous states, in 24 boxes
  [51, -180, 72, -155], // Alaska, west
  [51, -155, 72, -129], // Alaska, east
  [18.5, -161, 22.5, -154.5], // Hawaii
  [17.5, -67.5, 18.7, -64.4], // Puerto Rico and the US Virgin Islands
];

/** Tags the app reads (see parseOverpass in src/providers/osm.ts). */
export const KEEP_TAGS = ['man_made', 'height', 'operator', 'communication:mobile_phone:operator', 'name', 'ref'];

export function mastQuery([s, w, n, e]) {
  return `[out:json][timeout:300][bbox:${s},${w},${n},${e}];
(
  nwr["man_made"="communications_tower"];
  nwr["man_made"~"^(mast|tower)$"]["tower:type"~"communication"];
  nwr["communication:mobile_phone"="yes"];
);
out center tags qt;`;
}

/** An element with a position and only the kept tags, or null without a position. */
export function slimElement(e) {
  const lat = e.lat ?? e.center?.lat;
  const lon = e.lon ?? e.center?.lon;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const tags = {};
  for (const k of KEEP_TAGS) if (e.tags?.[k]) tags[k] = String(e.tags[k]).slice(0, 200);
  return { type: e.type, id: e.id, lat: Math.round(lat * 1e6) / 1e6, lon: Math.round(lon * 1e6) / 1e6, tags };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** One box's elements, trying each server in turn and waiting out "busy" answers. */
async function queryBox(box, { fetchImpl, log, retryDelayMs }) {
  let lastError = 'no server answered';
  for (const url of ENDPOINTS) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      let res;
      try {
        res = await fetchImpl(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'cell-integrity-mapper weekly mast download' },
          body: new URLSearchParams({ data: mastQuery(box) }).toString(),
        });
      } catch (e) {
        lastError = `${new URL(url).host}: ${e.message}`;
        break; // unreachable: try the next server
      }
      if (res.status === 429 || res.status === 504) {
        lastError = `${new URL(url).host}: busy (HTTP ${res.status})`;
        if (attempt === 1) {
          log(`  ${lastError}; waiting before trying again`);
          await sleep(retryDelayMs);
          continue;
        }
        break;
      }
      if (!res.ok) {
        lastError = `${new URL(url).host}: HTTP ${res.status}`;
        break;
      }
      let json;
      try {
        json = await res.json();
      } catch {
        lastError = `${new URL(url).host}: the answer was not JSON`;
        break;
      }
      // A query that runs out of time or memory still answers 200, with a remark.
      if (json.remark && /error/i.test(json.remark)) {
        lastError = `${new URL(url).host}: ${String(json.remark).slice(0, 160)}`;
        break;
      }
      if (!Array.isArray(json.elements)) {
        lastError = `${new URL(url).host}: no elements in the answer`;
        break;
      }
      return json.elements;
    }
  }
  throw new Error(`Box [${box.join(', ')}]: ${lastError}`);
}

/**
 * Downloads every box and writes <dir>/masts.json. Throws (leaving any previous file in
 * place) if a box fails on every server: a partial download would drop masts.
 */
export async function downloadMasts({ dir, boxes = US_BOXES, fetchImpl = fetch, log = () => {}, pauseMs = 5000, retryDelayMs = 60_000, now = new Date() }) {
  const elements = new Map();
  for (let i = 0; i < boxes.length; i++) {
    if (i > 0) await sleep(pauseMs);
    const found = await queryBox(boxes[i], { fetchImpl, log, retryDelayMs });
    let kept = 0;
    for (const e of found) {
      const slim = slimElement(e);
      if (slim && !elements.has(`${e.type}/${e.id}`)) {
        elements.set(`${e.type}/${e.id}`, slim);
        kept++;
      }
    }
    log(`Box ${i + 1} of ${boxes.length} [${boxes[i].join(', ')}]: ${found.length} found, ${kept} new`);
  }
  mkdirSync(dir, { recursive: true });
  const part = join(dir, '.masts.json.part');
  writeFileSync(part, JSON.stringify({ downloaded: now.toISOString(), boxes, elements: [...elements.values()] }));
  renameSync(part, join(dir, 'masts.json'));
  return { count: elements.size };
}

// ---- command line -----------------------------------------------------------------------

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [dir] = process.argv.slice(2);
  if (!dir) {
    console.error('Usage: node scripts/download-masts.mjs <dir>');
    process.exit(2);
  }
  const output = (k, v) => process.env.GITHUB_OUTPUT && appendFileSync(process.env.GITHUB_OUTPUT, `${k}=${v}\n`);
  try {
    const { count } = await downloadMasts({ dir, log: (s) => console.log(s) });
    console.log(`${count.toLocaleString('en-US')} masts and towers`);
    output('downloaded', 'true');
  } catch (e) {
    const msg = String(e.message).replace(/[^A-Za-z0-9 _.,:;()[\]/-]/g, ' ').slice(0, 300);
    console.log(`::warning::OpenStreetMap masts not downloaded, so the site keeps the previous copy: ${msg}`);
    output('downloaded', 'false');
    process.exit(1);
  }
}
