import type { Cell, Filters, Generation, LatLon, Tower } from '../types';
import { bandSortKey, freqClass, generationOf, type FreqClass } from './bands';
import { distanceM } from './geo';

export const ALL_GENERATIONS: Generation[] = ['2G', '3G', '4G', '5G'];

/** Facet bucket for cells whose band or bandwidth is not known. */
export const UNKNOWN = '?';

export const DEFAULT_FILTERS: Filters = {
  generations: [...ALL_GENERATIONS],
  excludedCarriers: [],
  excludedBands: [],
  excludedBandwidths: [],
  maxDistanceKm: 0,
};

export const bandKey = (c: Cell): string => c.band ?? UNKNOWN;

export const bandwidthKey = (c: Cell): string =>
  c.bandwidthMHz !== undefined && c.bandwidthMHz > 0 ? formatBandwidth(c.bandwidthMHz) : UNKNOWN;

export function formatBandwidth(mhz: number): string {
  return Number.isInteger(mhz) ? String(mhz) : mhz.toFixed(1).replace(/\.0$/, '');
}

export function cellPasses(c: Cell, f: Filters): boolean {
  return (
    f.generations.includes(generationOf(c.tech)) &&
    !f.excludedCarriers.includes(c.carrierKey) &&
    !f.excludedBands.includes(bandKey(c)) &&
    !f.excludedBandwidths.includes(bandwidthKey(c))
  );
}

/**
 * Returns the towers that have at least one cell passing the filters, each carrying only
 * its passing cells. Distance is measured from `origin` when a max distance is set.
 */
export function applyFilters(towers: Tower[], f: Filters, origin?: LatLon): Tower[] {
  const out: Tower[] = [];
  const maxM = f.maxDistanceKm > 0 ? f.maxDistanceKm * 1000 : Infinity;
  for (const t of towers) {
    if (origin && maxM < Infinity && distanceM(origin, t) > maxM) continue;
    const cells = t.cells.filter((c) => cellPasses(c, f));
    if (cells.length === 0) continue;
    out.push(cells.length === t.cells.length ? t : { ...t, cells });
  }
  return out;
}

export interface Facet {
  key: string;
  label: string;
  count: number;
}

export interface Facets {
  generations: Facet[];
  carriers: Facet[];
  bands: (Facet & { freqClass?: FreqClass })[];
  bandwidths: Facet[];
  totalCells: number;
}

/** Option lists with counts over *all loaded* cells, so options never vanish while filtering. */
export function computeFacets(towers: Tower[]): Facets {
  const gen = new Map<string, number>();
  const carriers = new Map<string, { label: string; count: number }>();
  const bands = new Map<string, { count: number; freq?: number }>();
  const bws = new Map<string, number>();
  let total = 0;
  for (const t of towers) {
    for (const c of t.cells) {
      total++;
      const g = generationOf(c.tech);
      gen.set(g, (gen.get(g) ?? 0) + 1);
      const cr = carriers.get(c.carrierKey);
      if (cr) cr.count++;
      else carriers.set(c.carrierKey, { label: c.carrier, count: 1 });
      const bk = bandKey(c);
      const b = bands.get(bk);
      if (b) b.count++;
      else bands.set(bk, { count: 1, freq: c.freqMHz });
      const wk = bandwidthKey(c);
      bws.set(wk, (bws.get(wk) ?? 0) + 1);
    }
  }
  const unknownLast = (a: string, b: string) => (a === UNKNOWN ? 1 : 0) - (b === UNKNOWN ? 1 : 0);
  return {
    totalCells: total,
    generations: ALL_GENERATIONS.map((g) => ({ key: g, label: g, count: gen.get(g) ?? 0 })),
    carriers: [...carriers.entries()]
      .map(([key, v]) => ({ key, label: v.label, count: v.count }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)),
    bands: [...bands.entries()]
      .map(([key, v]) => ({
        key,
        label: key === UNKNOWN ? 'Unknown' : key,
        count: v.count,
        freqClass: freqClass(v.freq),
      }))
      .sort((a, b) => unknownLast(a.key, b.key) || bandSortKey(a.key) - bandSortKey(b.key)),
    bandwidths: [...bws.entries()]
      .map(([key, count]) => ({ key, label: key === UNKNOWN ? 'Unknown' : `${key} MHz`, count }))
      .sort((a, b) => unknownLast(a.key, b.key) || Number(a.key) - Number(b.key)),
  };
}

/** Toggles membership of `value` in an exclusion list. */
export function toggle(list: string[], value: string): string[] {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}

export function filtersActive(f: Filters): number {
  return (
    (ALL_GENERATIONS.length - f.generations.length > 0 ? 1 : 0) +
    (f.excludedCarriers.length ? 1 : 0) +
    (f.excludedBands.length ? 1 : 0) +
    (f.excludedBandwidths.length ? 1 : 0) +
    (f.maxDistanceKm > 0 ? 1 : 0)
  );
}
