/**
 * Physical masts and communication towers mapped in OpenStreetMap. Crowd-sourced cell
 * positions are estimates; a mapped structure nearby is often the real tower, so the app
 * offers to snap an estimated tower onto it.
 *
 * Inside the area this site's weekly mast job covers (the US), the masts come from its
 * own files under `osm/` (scripts/download-masts.mjs), with no API request: from the copy
 * on this device once the app has kept it (src/lib/nationwide.ts), else tile by tile from
 * the site. Elsewhere, or when the site has none, the app asks the Overpass API.
 */
import type { LatLon, Structure } from '../types';
import { distanceM } from '../lib/geo';
import { dataFetch } from '../lib/data-fetch';
import type { Store } from '../lib/offline-store';
import { keptSet, type KeptSet, type PackList } from '../lib/packs';
import { dataSiteBase } from '../lib/platform';

const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];

export function overpassQuery(c: LatLon, radiusM: number): string {
  const around = `(around:${Math.round(radiusM)},${c.lat.toFixed(6)},${c.lon.toFixed(6)})`;
  return `[out:json][timeout:25];
(
  nwr["man_made"="communications_tower"]${around};
  nwr["man_made"~"^(mast|tower)$"]["tower:type"~"communication"]${around};
  nwr["communication:mobile_phone"="yes"]${around};
);
out center tags 800;`;
}

interface OverpassElement {
  type: string;
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
}

export function parseOverpass(json: { elements?: OverpassElement[] }): Structure[] {
  const out: Structure[] = [];
  const seen = new Set<string>();
  for (const e of json.elements ?? []) {
    const lat = e.lat ?? e.center?.lat;
    const lon = e.lon ?? e.center?.lon;
    if (lat === undefined || lon === undefined) continue;
    const id = `osm:${e.type}/${e.id}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const t = e.tags ?? {};
    const height = parseFloat(t.height ?? '');
    out.push({
      id,
      lat,
      lon,
      kind: t.man_made === 'communications_tower' ? 'Communications tower' : t.man_made === 'mast' ? 'Mast' : t.man_made === 'tower' ? 'Tower' : 'Antenna site',
      operator: t.operator || t['communication:mobile_phone:operator'] || undefined,
      name: t.name || t.ref || undefined,
      heightM: Number.isFinite(height) ? height : undefined,
    });
  }
  return out;
}

// ---- this site's weekly tiles -----------------------------------------------------------

export interface MastManifest {
  format: number;
  version: string;
  downloaded?: string;
  /** The newest box's download time. */
  updated?: string;
  tileDeg: number;
  /** Boxes [south, west, north, east] the download covered. */
  boxes: [number, number, number, number][];
  masts: number;
  /** Masts per tile, keyed "row/col" with row = floor(lat / tileDeg), col = floor(lon / tileDeg). */
  tiles: Record<string, number>;
  /** The same masts in a hundred or so files, to keep them all (sites built before December 2026 have none). */
  packs?: PackList;
}

export interface MastSourceOptions {
  /** URL of the folder holding manifest.json; defaults to `osm/` beside the page (the website, in the apps). */
  base?: string;
  fetchImpl?: typeof fetch;
  /** Where the masts kept on this device are; null for none. */
  store?: Store | null;
}

const MANIFEST_TTL_MS = 30 * 60 * 1000;
/** Overpass searches are kept to this radius, to go easy on the public servers. */
const OVERPASS_MAX_M = 25_000;
const baseUrl = (o: MastSourceOptions) => o.base ?? new URL('osm/', dataSiteBase()).href;
/** URL of the folder with the weekly masts. */
export const mastBase = baseUrl;
// By default, saved offline areas answer when the network cannot (src/lib/data-fetch.ts).
const doFetch = (o: MastSourceOptions): typeof fetch => o.fetchImpl ?? dataFetch;

let manifestCache: { base: string; at: number; promise: Promise<MastManifest | null> } | null = null;
const tileCache = new Map<string, Structure[]>();

export function resetMastCache(): void {
  manifestCache = null;
  tileCache.clear();
}

/** URL of the weekly masts' manifest. */
export const mastManifestUrl = (opts: MastSourceOptions = {}) => `${baseUrl(opts)}manifest.json`;

/** Asks the site for the weekly masts' manifest: null when it has none; rejects when it does not answer. */
export async function siteMastManifest(opts: MastSourceOptions = {}): Promise<MastManifest | null> {
  const res = await doFetch(opts)(mastManifestUrl(opts), { cache: 'no-cache' });
  if (res.status >= 500 || res.status === 429) throw new Error(`Could not load the OpenStreetMap masts (HTTP ${res.status}).`);
  if (!res.ok) return null;
  const m = (await res.json().catch(() => null)) as MastManifest | null; // a missing file can come back as the site's HTML page
  return m?.format === 1 && m.tiles && Array.isArray(m.boxes) && m.tileDeg > 0 && m.version ? m : null;
}

/** The weekly masts' manifest, or null when this site has none (or no answer); kept for half an hour unless `force`. */
export function fetchMastManifest(opts: MastSourceOptions & { force?: boolean } = {}): Promise<MastManifest | null> {
  const base = baseUrl(opts);
  if (!opts.force && manifestCache?.base === base && Date.now() - manifestCache.at < MANIFEST_TTL_MS) return manifestCache.promise;
  let unreachable = false;
  const promise = siteMastManifest(opts).catch(() => {
    unreachable = true;
    return null;
  });
  manifestCache = { base, at: Date.now(), promise };
  // Offline: ask again next time rather than settle for Overpass.
  promise.then(() => unreachable && manifestCache?.promise === promise && (manifestCache = null));
  return promise;
}

/** The masts kept on this device, or null when they are not. */
export const keptMasts = (opts: MastSourceOptions = {}): Promise<KeptSet<MastManifest> | null> => keptSet<MastManifest>(baseUrl(opts), opts.store);

export const mastsCover = (m: MastManifest, c: LatLon) => m.boxes.some(([s, w, n, e]) => c.lat >= s && c.lat <= n && c.lon >= w && c.lon <= e);

/** Keys of the tiles with masts within `radiusM` of `c`. */
export function mastTilesAround(m: MastManifest, c: LatLon, radiusM: number): string[] {
  const d = m.tileDeg;
  const dLat = radiusM / 111_320;
  const dLon = radiusM / (111_320 * Math.max(0.01, Math.cos((Math.min(89.9, Math.abs(c.lat) + dLat) * Math.PI) / 180)));
  const keys: string[] = [];
  for (let row = Math.floor((c.lat - dLat) / d); row <= Math.floor((c.lat + dLat) / d); row++) {
    for (let col = Math.floor((c.lon - dLon) / d); col <= Math.floor((c.lon + dLon) / d); col++) {
      if (m.tiles[`${row}/${col}`]) keys.push(`${row}/${col}`);
    }
  }
  return keys;
}

export const mastTileUrl = (m: MastManifest, key: string, opts: MastSourceOptions = {}) =>
  `${baseUrl(opts)}t/${key}.json?v=${encodeURIComponent(m.version)}`;

async function loadMastTile(m: MastManifest, key: string, kept: KeptSet<MastManifest> | null, opts: MastSourceOptions, signal?: AbortSignal): Promise<Structure[]> {
  const url = mastTileUrl(m, key, opts);
  const hit = tileCache.get(url);
  if (hit) return hit;
  // On this device a tile is just its elements; the site's files wrap them as Overpass does.
  let masts = await kept?.tile(key).then((lines) => parseOverpass({ elements: JSON.parse(lines) }), () => undefined);
  if (!masts) {
    const res = await doFetch(opts)(url, { signal });
    if (res.status === 404) return [];
    if (!res.ok) throw new Error(`Could not load the OpenStreetMap masts (HTTP ${res.status}).`);
    masts = parseOverpass(await res.json());
  }
  if (tileCache.size > 200) tileCache.clear();
  tileCache.set(url, masts);
  return masts;
}

// ---- loading ----------------------------------------------------------------------------

async function loadFromOverpass(c: LatLon, radiusM: number, signal?: AbortSignal, opts: MastSourceOptions = {}): Promise<Structure[]> {
  const body = new URLSearchParams({ data: overpassQuery(c, Math.min(radiusM, OVERPASS_MAX_M)) });
  let lastErr: unknown;
  for (const url of ENDPOINTS) {
    try {
      const res = await doFetch(opts)(url, { method: 'POST', body, signal });
      if (!res.ok) throw new Error(`Overpass HTTP ${res.status}`);
      return parseOverpass(await res.json());
    } catch (e) {
      if ((e as Error).name === 'AbortError') throw e;
      lastErr = e;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Overpass unavailable');
}

/** Masts within `radiusM` of `c`: this device's or this site's weekly ones where they cover it, else from Overpass. */
export async function loadStructures(c: LatLon, radiusM: number, signal?: AbortSignal, opts: MastSourceOptions = {}): Promise<Structure[]> {
  const kept = await keptMasts(opts);
  const m = kept?.manifest ?? (await fetchMastManifest(opts));
  if (m && mastsCover(m, c)) {
    const lists = await Promise.all(mastTilesAround(m, c, radiusM).map((k) => loadMastTile(m, k, kept, opts, signal)));
    return lists.flat().filter((s) => distanceM(c, s) <= radiusM);
  }
  return loadFromOverpass(c, radiusM, signal, opts);
}
