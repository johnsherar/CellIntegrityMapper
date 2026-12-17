// Downloads the communication masts and towers mapped in OpenStreetMap, from the Overpass
// API, for the mast step in .github/workflows/deploy-pages.yml. It asks for the same
// features as the app's own search (src/providers/osm.ts), box by box over the US and its
// territories, one query at a time, waiting for a free query slot as the public Overpass
// servers ask of automated users.
//
// Usage: node scripts/download-masts.mjs <dir>
//
// Keeps <dir>/masts.json: { format: 2, boxes: [{ box, downloaded, elements }] }, with only
// the tags the app reads. Each run downloads the boxes it has never downloaded or last
// downloaded more than six days ago, oldest first, within a time budget. A box that fails
// keeps its previous masts and is tried again on the next run, and the file is rewritten
// after every box, so each run builds on the last.
//
// Exit codes: 0 when no box failed, 1 otherwise. In GitHub Actions the step outputs
// `changed=true` once the file has changed (the workflow then saves it to the cache).
// Data © OpenStreetMap contributors, ODbL 1.0.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const ENDPOINTS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];
export const FORMAT = 2;

const USER_AGENT = 'cell-integrity-mapper weekly mast download';
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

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
  return `[out:json][timeout:180][bbox:${s},${w},${n},${e}];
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

const boxKey = (box) => box.join(',');
const plural = (n, one, many) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));
/**
 * Server text for a log line: tags dropped, on one line, short. Overpass reports some
 * errors as an HTML page that opens with its title and licence: those are dropped too.
 */
const brief = (text, max = 200) =>
  String(text)
    .replace(/<[^>]*>/g, ' ')
    .replace(/OSM3S Response|The data included in this document is from www\.openstreetmap\.org\. The data is made available under ODbL\./g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

/** The boxes downloaded so far, keyed by box, from <dir>/masts.json. */
export function readMasts(dir) {
  const file = join(dir, 'masts.json');
  const boxes = new Map();
  if (!existsSync(file)) return boxes;
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    if (raw.format !== FORMAT || !Array.isArray(raw.boxes)) return boxes;
    for (const b of raw.boxes) {
      if (Array.isArray(b.box) && Array.isArray(b.elements) && !Number.isNaN(Date.parse(b.downloaded))) boxes.set(boxKey(b.box), b);
    }
  } catch {
    // A damaged file is replaced box by box.
  }
  return boxes;
}

function writeMasts(dir, entries) {
  mkdirSync(dir, { recursive: true });
  const part = join(dir, '.masts.json.part');
  writeFileSync(part, JSON.stringify({ format: FORMAT, boxes: entries }));
  renameSync(part, join(dir, 'masts.json'));
}

/**
 * Seconds until the server has a free query slot for us, from its status page: 0 when a
 * slot is free or the page says nothing useful.
 */
async function slotWaitS(url, fetchImpl) {
  try {
    const res = await fetchImpl(url.replace(/\/interpreter$/, '/status'), {
      headers: { 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return 0;
    const text = await res.text();
    if (/\d+ slots? available now/.test(text)) return 0;
    const waits = [...text.matchAll(/Slot available after: \S+, in (-?\d+) seconds?/g)].map((m) => Number(m[1]));
    return waits.length ? Math.max(0, Math.min(...waits)) : 0;
  } catch {
    return 0;
  }
}

/** One query to one server: { elements } or { error }. */
async function ask(url, box, { fetchImpl, requestTimeoutMs }) {
  let res;
  try {
    res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': USER_AGENT },
      body: new URLSearchParams({ data: mastQuery(box) }).toString(),
      signal: AbortSignal.timeout(requestTimeoutMs),
    });
  } catch (e) {
    return { error: e.name === 'TimeoutError' ? 'no answer in time' : `unreachable (${brief(e.cause?.code ?? e.message, 60)})` };
  }
  let text;
  try {
    text = await res.text();
  } catch (e) {
    return { error: `the answer was cut off (${brief(e.name === 'TimeoutError' ? 'out of time' : e.message, 60)})` };
  }
  if (res.status === 429) return { error: 'busy: too many requests (HTTP 429)' };
  if (res.status === 504) return { error: 'busy: server overloaded (HTTP 504)' };
  if (!res.ok) return { error: `HTTP ${res.status}: ${brief(text)}` };
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    return { error: `the answer was not JSON (${res.headers.get('content-type') ?? 'no content type'}): ${brief(text)}` };
  }
  // A query that runs out of time or memory still answers 200, with a remark.
  if (json.remark && /error/i.test(json.remark)) return { error: brief(json.remark) };
  if (!Array.isArray(json.elements)) return { error: 'no elements in the answer' };
  return { elements: json.elements };
}

/** A box's elements and the server that gave them: every server in turn, then again after each retry delay while time allows. */
async function queryBox(box, o) {
  const errors = [];
  for (let round = 0; round <= o.retryDelaysMs.length; round++) {
    if (round > 0) {
      if (o.outOfTime()) break;
      o.log(`  trying again in ${Math.round(o.retryDelaysMs[round - 1] / 1000)} s`);
      await o.sleep(o.retryDelaysMs[round - 1]);
    }
    for (const url of ENDPOINTS) {
      const host = new URL(url).host;
      const wait = Math.min(await slotWaitS(url, o.fetchImpl), Math.round(o.maxSlotWaitMs / 1000));
      if (wait > 0) {
        o.log(`  waiting ${wait} s for a free query slot on ${host}`);
        await o.sleep(wait * 1000);
      }
      const r = await ask(url, box, o);
      if (r.elements) return { elements: r.elements, host };
      errors.push(`${host}: ${r.error}`);
      o.log(`  ${host}: ${r.error}`);
    }
  }
  throw new Error(errors.at(-1) ?? 'no server answered');
}

/**
 * Downloads the boxes that are missing or older than `maxAgeMs` into <dir>/masts.json,
 * oldest first, until `budgetMs` is spent or `maxFailuresInARow` boxes in a row fail.
 * Boxes no longer in `boxes` are dropped. A failed download does not throw: the box keeps
 * its previous masts.
 */
export async function downloadMasts({
  dir,
  boxes = US_BOXES,
  fetchImpl = fetch,
  log = () => {},
  onChange = () => {},
  now = new Date(),
  maxAgeMs = 6 * DAY,
  budgetMs = 20 * MINUTE,
  pauseMs = 5000,
  retryDelaysMs = [30_000, 120_000],
  maxSlotWaitMs = 3 * MINUTE,
  requestTimeoutMs = 4 * MINUTE,
  maxFailuresInARow = 2,
  sleep = realSleep,
  clock = Date.now,
}) {
  const saved = readMasts(dir);
  const wanted = new Set(boxes.map(boxKey));
  const entries = () => boxes.filter((b) => saved.has(boxKey(b))).map((b) => saved.get(boxKey(b)));
  let changed = false;
  const save = () => {
    writeMasts(dir, entries());
    if (!changed) onChange();
    changed = true;
  };
  if ([...saved.keys()].some((k) => !wanted.has(k))) save();

  const age = (b) => {
    const s = saved.get(boxKey(b));
    return s ? now.getTime() - Date.parse(s.downloaded) : Infinity;
  };
  const due = boxes.filter((b) => age(b) > maxAgeMs).sort((a, b) => age(b) - age(a));

  const started = clock();
  const outOfTime = () => clock() - started > budgetMs;
  const errors = [];
  let downloaded = 0;
  let failedInARow = 0;
  let i = 0;
  for (; i < due.length; i++) {
    if (outOfTime()) {
      log(`Out of time; ${plural(due.length - i, 'box', 'boxes')} left for the next run.`);
      break;
    }
    if (failedInARow >= maxFailuresInARow) {
      log(`Stopping after ${plural(failedInARow, 'box', 'boxes')} in a row failed; ${plural(due.length - i, 'box', 'boxes')} left for the next run.`);
      break;
    }
    if (i > 0) await sleep(pauseMs);
    const box = due[i];
    const label = `Box ${i + 1} of ${due.length} [${box.join(', ')}]`;
    let found, host;
    try {
      ({ elements: found, host } = await queryBox(box, { fetchImpl, log, sleep, outOfTime, retryDelaysMs, maxSlotWaitMs, requestTimeoutMs }));
    } catch (e) {
      errors.push(`[${box.join(', ')}] ${e.message}`);
      failedInARow++;
      log(`${label}: failed; ${saved.has(boxKey(box)) ? 'it keeps its previous masts' : 'it is tried again on the next run'}`);
      continue;
    }
    failedInARow = 0;
    const elements = new Map();
    for (const e of found) {
      const slim = slimElement(e);
      if (slim) elements.set(`${slim.type}/${slim.id}`, slim);
    }
    saved.set(boxKey(box), { box, downloaded: now.toISOString(), elements: [...elements.values()] });
    save();
    downloaded++;
    log(`${label}: ${plural(elements.size, 'mast', 'masts')}, from ${host}`);
  }

  const masts = new Set(entries().flatMap((b) => b.elements.map((e) => `${e.type}/${e.id}`)));
  return {
    changed,
    downloaded,
    failed: errors.length,
    errors,
    waiting: due.length - i,
    upToDate: boxes.length - due.length,
    covered: entries().length,
    boxes: boxes.length,
    masts: masts.size,
  };
}

// ---- command line -----------------------------------------------------------------------

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [dir] = process.argv.slice(2);
  if (!dir) {
    console.error('Usage: node scripts/download-masts.mjs <dir>');
    process.exit(2);
  }
  const output = (k, v) => process.env.GITHUB_OUTPUT && appendFileSync(process.env.GITHUB_OUTPUT, `${k}=${v}\n`);
  const clean = (s) => String(s).replace(/[^A-Za-z0-9 _.,:;()[\]/'=+-]/g, ' ');
  let changed = false;
  try {
    // Push builds pass a shorter budget, so a deploy is not held up for long.
    const minutes = Number(process.env.MAST_BUDGET_MINUTES);
    const r = await downloadMasts({
      dir,
      ...(minutes > 0 ? { budgetMs: minutes * 60_000 } : {}),
      log: (s) => console.log(s),
      onChange: () => {
        changed = true;
        output('changed', 'true');
      },
    });
    const line = `Boxes downloaded: ${r.downloaded}, failed: ${r.failed}, left for the next run: ${r.waiting}, already up to date: ${r.upToDate}. Masts and towers: ${r.masts.toLocaleString('en-US')}, in ${r.covered} of the ${r.boxes} boxes.`;
    console.log(line);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### OpenStreetMap mast download\n\n${line}\n`);
    if (r.failed) {
      console.log(
        `::warning::OpenStreetMap mast boxes not downloaded: ${r.failed}. They keep their previous masts, if any, and are tried again on the next run. Last error: ${clean(r.errors.at(-1)).slice(0, 300)}`,
      );
    }
    if (!changed) output('changed', 'false');
    process.exit(r.failed ? 1 : 0);
  } catch (e) {
    console.log(`::warning::The OpenStreetMap mast download stopped: ${clean(e.message).slice(0, 300)}`);
    if (!changed) output('changed', 'false');
    process.exit(1);
  }
}
