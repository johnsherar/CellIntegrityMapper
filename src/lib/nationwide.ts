/**
 * Keeps every tower and mast the site has on this device, so a search anywhere in the
 * country works with no signal. The cells and the masts are two sets, each published as a
 * hundred or so packs (scripts/packs.mjs); this downloads them and, by the update policy,
 * what has changed since. src/lib/packs.ts reads them back.
 *
 * - A pack is named by its content. A download cut short carries on where it stopped, and
 *   an update fetches only the packs that differ.
 * - An update takes over only once all of it is here: until then searches use the copy
 *   from before. The very first download has none, so it is used as it grows, starting
 *   with the packs nearest the user; the site answers for the rest.
 */
import type { LatLon, OfflineUpdates } from '../types';
import { dailyBase, dataDate, fetchDailyManifest, type DailyManifest, type DailySourceOptions } from '../providers/daily';
import { mastBase, siteMastManifest, type MastManifest, type MastSourceOptions } from '../providers/osm';
import { distanceM } from './geo';
import { offlineStore, type Store, type StoreCache } from './offline-store';
import { forgetKept, isGzip, PACK_CACHE, packList, packUrl, type PackedManifest, type PackList } from './packs';

const DAY_MS = 24 * 60 * 60 * 1000;
const CONCURRENCY = 3;
/** With nothing received for this long, a download is given up. A slow one may take its time. */
const STALL_MS = 30_000;
const RETRY_DELAYS_MS = [1_000, 4_000];

export type SetId = 'cells' | 'masts';
/** The policies that update by themselves. */
export type AutoUpdates = Exclude<OfflineUpdates, 'manual'>;

/** What this device holds of one set. */
export interface KeptInfo {
  version: string;
  /** When the data was collected (ISO time). */
  date: string;
  /** Cells or masts. */
  count: number;
  bytes: number;
  /** False while its first download is under way (or was cut short). */
  complete: boolean;
}

export interface Nationwide {
  /** Whether this device has been looked at yet; until then the rest says nothing. */
  known: boolean;
  cells: KeptInfo | null;
  masts: KeptInfo | null;
  /** The area covered, e.g. "the United States". */
  label: string;
  /** Bytes fetched and to fetch, while a download runs. */
  progress: { done: number; total: number } | null;
  /** Why the last download did not finish. */
  error: string | null;
  /** When the site's cells were collected, from the last look at the site (ISO time). */
  siteDate: string | null;
}

export interface NationwideEnv {
  store: Store;
  fetchImpl: typeof fetch;
  daily?: DailySourceOptions;
  masts?: MastSourceOptions;
  now(): number;
  /** Waits before a retry. */
  wait(ms: number): Promise<void>;
}

function defaultEnv(): NationwideEnv | null {
  const store = offlineStore();
  return store && { store, fetchImpl: (...a) => fetch(...a), now: Date.now, wait: (ms) => new Promise((r) => setTimeout(r, ms)) };
}

// ---- the two sets -----------------------------------------------------------------------

interface DataSet {
  id: SetId;
  base: string;
  /** How much newer the site's data must be before each policy fetches it, ms. */
  minAge: Record<AutoUpdates, number>;
  /** The site's manifest, asked for afresh, or null if it has none. Rejects when the site cannot be reached. */
  site(): Promise<PackedManifest | null>;
  info(m: PackedManifest): Pick<KeptInfo, 'date' | 'count'>;
}

function dataSets(env: NationwideEnv): DataSet[] {
  const daily = { ...env.daily, fetchImpl: env.fetchImpl };
  const masts = { ...env.masts, fetchImpl: env.fetchImpl };
  // The site fetches new cells every day, and the masts about once a week, give or take a few hours.
  const week = 6.5 * DAY_MS;
  return [
    {
      id: 'cells',
      base: dailyBase(daily),
      minAge: { daily: 0.8 * DAY_MS, weekly: week },
      site: () =>
        fetchDailyManifest({ ...daily, force: true }).catch((e: { kind?: string }) => {
          if (e.kind === 'missing') return null;
          throw e;
        }),
      info: (m) => ({ date: dataDate(m as DailyManifest), count: (m as DailyManifest).cells }),
    },
    {
      id: 'masts',
      base: mastBase(masts),
      minAge: { daily: week, weekly: week },
      site: () => siteMastManifest(masts),
      info: (m) => ({ date: (m as MastManifest).updated ?? (m as MastManifest).downloaded ?? '', count: (m as MastManifest).masts }),
    },
  ];
}

const manifestUrl = (s: DataSet) => `${s.base}manifest.json`;
const urlsOf = (s: DataSet, list: PackList) => Object.entries(list.files).map(([key, [hash]]) => packUrl(s.base, key, hash));

/** The manifest kept on this device for a set, if it is one this app can read. */
async function keptManifest(cache: StoreCache, s: DataSet): Promise<PackedManifest | null> {
  const res = await cache.match(manifestUrl(s));
  const m = res ? ((await res.json().catch(() => null)) as PackedManifest | null) : null;
  return packList(m) ? m : null;
}

// ---- what the app knows, for the panels --------------------------------------------------

const EMPTY: Nationwide = { known: false, cells: null, masts: null, label: '', progress: null, error: null, siteDate: null };
let state: Nationwide = EMPTY;
const listeners = new Set<() => void>();

export const nationwide = (): Nationwide => state;

/** Calls `f` whenever the state changes; returns the way to stop. */
export function onNationwideChanged(f: () => void): () => void {
  listeners.add(f);
  return () => listeners.delete(f);
}

function setState(patch: Partial<Nationwide>): void {
  state = { ...state, ...patch };
  listeners.forEach((f) => f());
}

const sameCopy = (a: KeptInfo | null, b: KeptInfo | null) => a?.version === b?.version && a?.complete === b?.complete;

/** Forgets the state (tests). */
export function resetNationwide(): void {
  state = EMPTY;
  forgetKept();
}

/** True once every tower of the site's area is on this device. */
export const cellsKept = () => state.cells?.complete === true;
export const mastsKept = () => state.masts?.complete === true;

/** Looks at what this device holds, and updates the state. */
export async function readNationwide(env: NationwideEnv | null = defaultEnv()): Promise<Nationwide> {
  if (!env) return state;
  const patch: Partial<Nationwide> = { known: true, cells: null, masts: null };
  try {
    const cache = await env.store.open(PACK_CACHE);
    const have = new Set((await cache.keys()).map((k) => k.url));
    for (const s of dataSets(env)) {
      const m = await keptManifest(cache, s);
      const list = packList(m);
      if (!m || !list) continue;
      patch[s.id] = { version: m.version, ...s.info(m), bytes: list.bytes, complete: urlsOf(s, list).every((u) => have.has(u)) };
      if (s.id === 'cells') patch.label = (m as DailyManifest).label ?? '';
    }
  } catch {
    // Storage is switched off or broken: the app works from the site.
  }
  // Another of the app's tabs may have updated the copy: read it afresh.
  if (!sameCopy(state.cells, patch.cells ?? null) || !sameCopy(state.masts, patch.masts ?? null)) forgetKept();
  setState(patch);
  return state;
}

// ---- downloading ------------------------------------------------------------------------

interface PackFile {
  set: DataSet;
  url: string;
  bytes: number;
  /** Distance from the user, metres: the nearest come first. */
  dist: number;
}

interface Plan {
  /** The sets to bring up to date: the site's manifest and packs, and those of the copy here, if any. */
  sets: { set: DataSet; manifest: PackedManifest; list: PackList; old: PackList | null }[];
  files: PackFile[];
  bytes: number;
  /** Whether the site, or this device, has packs of cells. */
  cells: boolean;
}

/**
 * What an update would fetch: the sets that are missing, incomplete, or due a newer build
 * by `policy` ("now" takes any newer build). Asks the site only about those.
 */
async function planUpdate(policy: AutoUpdates | 'now', env: NationwideEnv, near?: LatLon): Promise<Plan> {
  const cache = await env.store.open(PACK_CACHE);
  const have = new Set((await cache.keys()).map((k) => k.url));
  const plan: Plan = { sets: [], files: [], bytes: 0, cells: false };
  for (const set of dataSets(env)) {
    const kept = await keptManifest(cache, set);
    const complete = kept !== null && urlsOf(set, packList(kept)!).every((u) => have.has(u));
    if (set.id === 'cells') plan.cells = kept !== null;
    const minAge = policy === 'now' ? 0 : set.minAge[policy];
    const date = kept ? Date.parse(set.info(kept).date) : NaN;
    // Too young for this policy, whatever the site has.
    if (complete && policy !== 'now' && env.now() - date < minAge) continue;
    const site = await set.site();
    if (set.id === 'cells' && site) setState({ siteDate: set.info(site).date, label: (site as DailyManifest).label ?? '' });
    const list = packList(site);
    if (!site || !list) continue; // nothing to keep on this site
    if (set.id === 'cells') plan.cells = true;
    // Versions are times. The site's can be the older one: a saved copy, answering for a lost connection.
    if (kept && site.version < kept.version) continue;
    if (complete && (site.version === kept.version || Date.parse(set.info(site).date) - date < minAge)) continue;
    plan.sets.push({ set, manifest: site, list, old: packList(kept) });
    for (const [key, [hash, bytes]] of Object.entries(list.files)) {
      const url = packUrl(set.base, key, hash);
      if (have.has(url)) continue;
      const [row, col] = key.split('/').map(Number);
      const deg = list.side * ((site as DailyManifest | MastManifest).tileDeg ?? 0.25);
      const dist = near ? distanceM(near, { lat: (row + 0.5) * deg, lon: (col + 0.5) * deg }) : 0;
      plan.files.push({ set, url, bytes, dist });
      plan.bytes += bytes;
    }
  }
  plan.files.sort((a, b) => a.dist - b.dist);
  return plan;
}

const isAbort = (e: unknown) => (e as Error)?.name === 'AbortError';
const stopped = () => new DOMException('The download was stopped.', 'AbortError');

/**
 * Fetches one pack, whole; tries again after a short wait when the connection fails.
 * `onBytes` hears how much of it has arrived.
 */
async function fetchPack(f: PackFile, env: NationwideEnv, signal: AbortSignal | undefined, onBytes: (n: number) => void): Promise<Uint8Array<ArrayBuffer>> {
  for (let attempt = 0; ; attempt++) {
    if (signal?.aborted) throw stopped();
    const ac = new AbortController();
    const stop = () => ac.abort();
    signal?.addEventListener('abort', stop, { once: true });
    let timer = setTimeout(stop, STALL_MS);
    try {
      const res = await env.fetchImpl(f.url, { signal: ac.signal, priority: 'low' });
      if (res.status === 404) throw new SiteChanged();
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      const parts: Uint8Array<ArrayBuffer>[] = [];
      let got = 0;
      const reader = res.body.getReader();
      for (let r = await reader.read(); !r.done; r = await reader.read()) {
        clearTimeout(timer);
        timer = setTimeout(stop, STALL_MS);
        parts.push(r.value);
        got += r.value.length;
        onBytes(Math.min(got, f.bytes));
      }
      const body = new Uint8Array(await new Blob(parts).arrayBuffer());
      // A Wi-Fi sign-in page answers anything with its own page: keep only what is a pack.
      // Some servers unzip a .gz file as they send it, which is fine too.
      const whole = isGzip(body) ? body.length === f.bytes : new TextDecoder().decode(body.subarray(0, 5)) === 'pack ';
      if (!whole) throw new Error('not the file asked for');
      return body;
    } catch (e) {
      if (signal?.aborted) throw stopped();
      onBytes(0);
      if (e instanceof SiteChanged) throw e;
      // Its own error, as a stall ends in an AbortError too, which elsewhere means "stopped on purpose".
      if (attempt >= RETRY_DELAYS_MS.length) throw new Error('The connection was lost.', { cause: e });
      await env.wait(RETRY_DELAYS_MS[attempt]);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
    }
  }
}

/** The site published a new build while this one was downloading. */
class SiteChanged extends Error {
  constructor() {
    super('The site published newer files in the meantime. The next download fetches those.');
  }
}

function failure(e: unknown, left: number): string {
  if (e instanceof SiteChanged) return e.message;
  if ((e as Error)?.name === 'QuotaExceededError') return `Not enough storage on this device: ${(left / 1e6).toFixed(1)} MB more is needed.`;
  return 'The connection was lost. What has arrived is kept, and the next download carries on from there.';
}

export interface UpdateOptions {
  env?: NationwideEnv | null;
  /** Where the user is: the packs around it come first. */
  near?: LatLon;
  signal?: AbortSignal;
}

/** One update at a time, across the app's tabs too: a second would fetch the same packs. */
async function alone(task: () => Promise<void>): Promise<void> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  if (!locks) return task();
  await locks.request('cim-nationwide', { ifAvailable: true }, (lock) => (lock ? task() : undefined));
}

let running: { done: Promise<boolean>; signal?: AbortSignal } | null = null;

/**
 * Brings this device's towers and masts up to date by `policy`; with "now", to the site's
 * newest build. Resolves to whether they are; what went wrong, if anything, is in the state.
 */
export function updateNationwide(policy: AutoUpdates | 'now', opts: UpdateOptions = {}): Promise<boolean> {
  // One under way will do, unless it is being stopped, or is a routine check, which may find
  // nothing due yet where someone asking for it wants the newest: then this one follows it.
  if (running && (policy === 'now' || running.signal?.aborted)) return running.done.then(() => updateNationwide(policy, opts));
  running ??= { done: update(policy, opts).finally(() => (running = null)), signal: opts.signal };
  return running.done;
}

async function update(policy: AutoUpdates | 'now', opts: UpdateOptions): Promise<boolean> {
  const env = opts.env === undefined ? defaultEnv() : opts.env;
  if (!env) return false;
  let ok = false;
  let error: string | null = null;
  let left: number | null = null; // bytes still to fetch, once that is known
  try {
    await alone(async () => {
      const plan = await planUpdate(policy, env, opts.near);
      if (plan.sets.length) {
        left = plan.bytes;
        await download(plan, env, opts.signal, (n) => (left = (left ?? 0) - n));
      }
      ok = true;
    });
  } catch (e) {
    // Stopped on purpose: nothing to report. A look at the site that fails matters only to someone waiting for it.
    if (left !== null) error = isAbort(e) ? null : failure(e, left);
    else if (policy === 'now' || !cellsKept()) error = 'Could not reach the site. Check your connection.';
  }
  await readNationwide(env);
  setState({ progress: null, error });
  return ok;
}

/** Drops the packs of a set that are in none of `lists`. */
async function prune(cache: StoreCache, set: DataSet, lists: PackList[]): Promise<void> {
  const used = new Set([manifestUrl(set), ...lists.flatMap((l) => urlsOf(set, l))]);
  for (const { url } of await cache.keys()) if (url.startsWith(set.base) && !used.has(url)) await cache.delete(url);
}

async function download(plan: Plan, env: NationwideEnv, signal: AbortSignal | undefined, onKept: (bytes: number) => void): Promise<void> {
  const cache = await env.store.open(PACK_CACHE);
  /** Makes the new build of a set the one searches use. */
  const switchTo = async (s: Plan['sets'][number]) => {
    await cache.put(manifestUrl(s.set), new Response(JSON.stringify(s.manifest), { headers: { 'content-type': 'application/json' } }));
    forgetKept();
  };
  for (const s of plan.sets) {
    // With no copy yet, the new one serves from its first pack on.
    if (!s.old) await switchTo(s);
    // An update cut short may have left packs that the site has replaced since.
    else await prune(cache, s.set, [s.old, s.list]);
  }
  await readNationwide(env);

  let done = 0;
  const show = () => {
    const pct = (n: number) => Math.floor((100 * n) / (plan.bytes || 1));
    if (!state.progress || pct(done) !== pct(state.progress.done)) setState({ progress: { done, total: plan.bytes }, error: null });
  };
  show();
  const files = [...plan.files];
  const worker = async () => {
    for (let f = files.shift(); f; f = files.shift()) {
      let got = 0;
      const arrived = (n: number) => {
        done += n - got;
        got = n;
        show();
      };
      const body = await fetchPack(f, env, signal, arrived);
      await cache.put(f.url, new Response(body, { headers: { 'content-type': 'application/gzip' } }));
      arrived(f.bytes);
      onKept(f.bytes);
    }
  };
  const ends = await Promise.allSettled(
    Array.from({ length: Math.min(CONCURRENCY, files.length) }, () =>
      worker().catch((e) => {
        files.length = 0; // the others finish the pack they are on, and stop
        throw e;
      }),
    ),
  );
  const failed = ends.find((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (failed) throw failed.reason;

  // Everything is here: switch to it, then drop what only the old copy used.
  for (const s of plan.sets) {
    await switchTo(s);
    await prune(cache, s.set, [s.list]);
  }
}

export interface SiteOffer {
  /** Whether there are cells to keep at all: a site can have none, or none in packs. */
  cells: boolean;
  /** What "Update now" would fetch, bytes: 0 when nothing is new. */
  bytes: number;
  /** When the site's data was collected (ISO time), if any of it is new. */
  date: string | null;
}

/** What the site has that this device does not; null when it cannot be reached. */
export async function siteOffer(env: NationwideEnv | null = defaultEnv()): Promise<SiteOffer | null> {
  if (!env) return null;
  try {
    const plan = await planUpdate('now', env);
    const first = plan.bytes > 0 ? plan.sets[0] : null; // the same data, published again, is nothing new
    return { cells: plan.cells, bytes: plan.bytes, date: first && first.set.info(first.manifest).date };
  } catch {
    return null;
  }
}
