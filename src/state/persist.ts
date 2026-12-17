import type { Filters, LatLon, Observer, Settings } from '../types';
import { DEFAULT_FILTERS } from '../lib/filters';

const KEY = 'cim:v1:';

export const DEFAULT_SETTINGS: Settings = {
  source: 'demo',
  radiusKm: 3,
  dailyRadiusKm: 12,
  autoWiden: true,
  opencellidKey: '',
  opencellidBudget: 40,
  opencellidGenerations: ['2G', '3G', '4G', '5G'],
  opencellidCarriers: null,
  showStructures: false,
  coverage: 'sectors',
  coverageSelectedOnly: false,
  colorBy: 'tech',
  basemap: 'streets',
  environment: 'suburban',
  rxGainDbi: 0,
  rxHeightM: 3,
  alignToleranceDeg: 3,
  towerSort: 'signal',
  offlineUpdates: 'weekly',
};

/** Denver, Colorado — a neutral starting point until the user picks a location. */
export const DEFAULT_OBSERVER: Observer = { lat: 39.7392, lon: -104.9903, kind: 'default', label: 'Denver, CO' };

function read<T>(name: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(KEY + name);
    if (!raw) return fallback;
    const v = JSON.parse(raw);
    if (fallback && typeof fallback === 'object' && !Array.isArray(fallback)) return { ...fallback, ...v };
    return v as T;
  } catch {
    return fallback;
  }
}

function write(name: string, value: unknown): void {
  try {
    localStorage.setItem(KEY + name, JSON.stringify(value));
  } catch {
    /* storage unavailable (private mode) — settings just won't persist */
  }
}

export const loadSettings = (): Settings => read('settings', DEFAULT_SETTINGS);
/** False on a first visit, before anything has been saved. */
export function hasSavedSettings(): boolean {
  try {
    return localStorage.getItem(KEY + 'settings') !== null;
  } catch {
    return false;
  }
}
export const saveSettings = (s: Settings) => write('settings', s);
export const loadFilters = (): Filters => read('filters', DEFAULT_FILTERS);
export const saveFilters = (f: Filters) => write('filters', f);
export const loadObserver = (): Observer | null => read<Observer | null>('observer', null);
export const saveObserver = (o: Observer) => write('observer', o);
export const loadOverrides = (): Record<string, LatLon> => read('overrides', {} as Record<string, LatLon>);
export const saveOverrides = (o: Record<string, LatLon>) => write('overrides', o);

/** Location from the URL hash `#zoom/lat/lon` (shareable links). */
export function readHash(): { lat: number; lon: number; zoom: number } | null {
  const m = location.hash.match(/^#(\d{1,2}(?:\.\d+)?)\/(-?\d+(?:\.\d+)?)\/(-?\d+(?:\.\d+)?)/);
  if (!m) return null;
  const zoom = Number(m[1]);
  const lat = Number(m[2]);
  const lon = Number(m[3]);
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat, lon, zoom };
}

export function writeHash(lat: number, lon: number, zoom: number): void {
  const h = `#${Math.round(zoom)}/${lat.toFixed(5)}/${lon.toFixed(5)}`;
  if (location.hash !== h) history.replaceState(null, '', h);
}
