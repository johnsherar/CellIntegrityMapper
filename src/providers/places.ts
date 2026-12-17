/**
 * Offline place search: US cities, towns and ZIP codes from the Census Bureau's gazetteer
 * files (public domain), published with the app under `places/` (scripts/build-places.mjs)
 * and kept by its service worker. A ZIP code or "City, ST" is found with no address-search
 * request and with no signal; anything else goes to the address search, which falls back
 * to this list when it cannot be reached.
 */
import type { LatLon } from '../types';
import type { Place } from './geocode';

export const STATES: Record<string, string> = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut',
  DE: 'Delaware', DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois',
  IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland',
  MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana',
  NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York',
  NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania',
  RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah',
  VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
  PR: 'Puerto Rico', VI: 'U.S. Virgin Islands', GU: 'Guam', AS: 'American Samoa', MP: 'Northern Mariana Islands',
};

const ABBREVIATIONS: Record<string, string> = { saint: 'st', sainte: 'ste', fort: 'ft', mount: 'mt' };

/** A name for matching: no accents, case or punctuation, and "Saint" spelled "St". */
export function normalizeName(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[.'’]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\b(saint|sainte|fort|mount)\b/g, (w) => ABBREVIATIONS[w]);
}

const STATE_BY_NAME = new Map(Object.entries(STATES).map(([code, name]) => [normalizeName(name), code]));
/** State names, longest first, so "West Virginia" wins over "Virginia". */
const STATE_NAMES = [...STATE_BY_NAME.keys()].sort((a, b) => b.length - a.length);

/** The USPS code for "CO", "co" or "Colorado", else undefined. */
export function stateCode(s: string): string | undefined {
  const t = s.trim();
  if (/^[A-Za-z]{2}$/.test(t) && STATES[t.toUpperCase()]) return t.toUpperCase();
  return STATE_BY_NAME.get(normalizeName(t));
}

export interface UsPlaceQuery {
  zip?: string;
  name?: string;
  state?: string;
  /** More than a place: a street address, say. */
  street: boolean;
}

const COUNTRY = /[\s,]+(usa|u\.s\.a\.?|us|u\.s\.|united states(?: of america)?)$/i;

/** Reads a query as a US ZIP code and/or "City, ST", with whatever comes before. */
export function parseUsPlace(query: string): UsPlaceQuery {
  let t = query.trim().replace(COUNTRY, '').trim();
  const q: UsPlaceQuery = { street: false };
  const zip = /(?:^|[\s,])(\d{5})(?:-\d{4})?$/.exec(t);
  if (zip) {
    q.zip = zip[1];
    t = t.slice(0, zip.index).replace(/[\s,]+$/, '');
  }
  const parts = t.split(',').map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return q;
  const last = stateCode(parts[parts.length - 1]);
  if (last && parts.length >= 2) {
    q.state = last;
    q.name = parts[parts.length - 2];
    q.street = parts.length > 2;
  } else if (last && q.zip) {
    q.state = last; // "CO 80401"
  } else if (last) {
    q.name = parts[0]; // "Washington": the state, or Washington, DC?
  } else if (parts.length === 1) {
    const words = normalizeName(parts[0]);
    const code = /^(.{2,}) ([a-z]{2})$/.exec(words);
    const named = STATE_NAMES.find((n) => words.endsWith(` ${n}`) && words.length > n.length + 2);
    if (code && STATES[code[2].toUpperCase()]) {
      q.name = code[1];
      q.state = code[2].toUpperCase();
    } else if (named) {
      q.name = words.slice(0, -named.length - 1);
      q.state = STATE_BY_NAME.get(named);
    } else {
      q.name = parts[0];
    }
  } else {
    q.name = parts[parts.length - 1]; // "Main St, Golden": the town is last
    q.street = true;
  }
  if (q.name && /\d/.test(q.name)) {
    q.name = undefined;
    q.street = true;
  }
  return q;
}

// ---- the list ---------------------------------------------------------------------------

interface Row extends LatLon {
  name: string;
  norm: string;
  state: string;
  /** Land area, km². */
  areaKm2: number;
}

export interface PlaceIndex {
  /** Largest land area first. */
  places: Row[];
  zips: Map<string, LatLon>;
}

const rows = (text: string) => text.split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.split('\t'));

export function parsePlaceIndex(placesTsv: string, zipsTsv: string): PlaceIndex {
  const places: Row[] = [];
  for (const [name, state, lat, lon, area] of rows(placesTsv)) {
    if (name && state && lat && lon) places.push({ name, norm: normalizeName(name), state, lat: Number(lat), lon: Number(lon), areaKm2: Number(area) || 0 });
  }
  const zips = new Map<string, LatLon>();
  for (const [zip, lat, lon] of rows(zipsTsv)) if (zip && lat && lon) zips.set(zip, { lat: Number(lat), lon: Number(lon) });
  return { places, zips };
}

const kmBetween = (a: LatLon, b: LatLon) => Math.hypot(a.lat - b.lat, (a.lon - b.lon) * Math.cos((a.lat * Math.PI) / 180)) * 111.32;

/**
 * The place `p` is most likely in, for naming a ZIP code or a spot: the nearest, with
 * distance measured in each place's own size, so downtown Denver is in Denver rather
 * than the small town whose middle happens to be closer.
 */
function placeAt(idx: PlaceIndex, p: LatLon): { place: Row; km: number } | undefined {
  let best: { place: Row; km: number } | undefined;
  let bestScore = Infinity;
  for (const r of idx.places) {
    if (Math.abs(r.lat - p.lat) > 1 || Math.abs(r.lon - p.lon) > 1.5) continue;
    const km = kmBetween(p, r);
    const score = km / Math.max(1, Math.sqrt(r.areaKm2 / Math.PI));
    if (score < bestScore) {
      bestScore = score;
      best = { place: r, km };
    }
  }
  return best;
}

const MAX_RESULTS = 6;

/**
 * Places in the list for `query`: a ZIP code first, then the place named, in the state
 * given. Strict (the default) answers only a ZIP code or "City, ST" with an exact name, as
 * the address search would; `loose` also tries a name alone, the start of a name, and the
 * town or ZIP code of a street address.
 */
export function findPlaces(idx: PlaceIndex, query: string, loose = false): Place[] {
  const q = parseUsPlace(query);
  if (!loose && (q.street || !(q.zip || (q.name && q.state)))) return [];
  if (q.zip) {
    const z = idx.zips.get(q.zip);
    if (z) {
      const town = placeAt(idx, z)?.place;
      return [{ ...z, label: town ? `${q.zip} · ${town.name}, ${town.state}` : `ZIP ${q.zip}`, type: 'postcode', local: true }];
    }
  }
  const name = q.name ? normalizeName(q.name) : '';
  if (!name) return [];
  const inState = (r: Row) => !q.state || r.state === q.state;
  let hits = idx.places.filter((r) => inState(r) && r.norm === name);
  if (!hits.length && loose) hits = idx.places.filter((r) => inState(r) && (r.norm.startsWith(name) || r.norm.includes(` ${name}`)));
  const found: Place[] = hits.slice(0, MAX_RESULTS).map((r) => ({ lat: r.lat, lon: r.lon, label: `${r.name}, ${r.state}`, type: 'place', local: true }));
  // Same-named places in one state: tell them apart by position.
  for (const p of found) {
    if (found.filter((o) => o.label === p.label).length > 1) p.label = `${p.label} (${p.lat.toFixed(2)}, ${p.lon.toFixed(2)})`;
  }
  return found;
}

// ---- loading ----------------------------------------------------------------------------

export interface PlaceSourceOptions {
  /** URL of the folder holding the lists; defaults to `places/` beside the page. */
  base?: string;
  fetchImpl?: typeof fetch;
}

let indexPromise: Promise<PlaceIndex> | null = null;

export function resetPlaceIndex(): void {
  indexPromise = null;
}

/** The place list, downloaded once (or read from the service worker's copy). */
export function loadPlaceIndex(opts: PlaceSourceOptions = {}): Promise<PlaceIndex> {
  if (!indexPromise) {
    const base = opts.base ?? new URL('places/', document.baseURI).href;
    const get = async (file: string) => {
      const res = await (opts.fetchImpl ?? fetch)(`${base}${file}`);
      if (!res.ok) throw new Error(`The built-in place list is unavailable (HTTP ${res.status}).`);
      return res.text();
    };
    const promise = Promise.all([get('us-places.tsv'), get('us-zips.tsv')]).then(([p, z]) => parsePlaceIndex(p, z));
    indexPromise = promise;
    promise.catch(() => indexPromise === promise && (indexPromise = null)); // try again next time
  }
  return indexPromise;
}

/** "Denver, CO": the listed place `p` is in or near, if one is within `maxKm`. */
export async function nearestPlaceName(p: LatLon, maxKm = 25, opts?: PlaceSourceOptions): Promise<string | null> {
  const at = placeAt(await loadPlaceIndex(opts), p);
  return at && at.km <= maxKm ? `${at.place.name}, ${at.place.state}` : null;
}

/** ZIP codes and "City, ST" from the list, before any request; [] for anything else. */
export async function quickPlaces(query: string, opts?: PlaceSourceOptions): Promise<Place[]> {
  const q = parseUsPlace(query);
  if (q.street || !(q.zip || (q.name && q.state))) return [];
  return findPlaces(await loadPlaceIndex(opts), query);
}

/** The list's best guesses for any query: for when the address search fails. */
export async function offlinePlaces(query: string, opts?: PlaceSourceOptions): Promise<Place[]> {
  return findPlaces(await loadPlaceIndex(opts), query, true);
}
