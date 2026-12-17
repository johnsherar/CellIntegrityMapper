import L from 'leaflet';
import type { ColorBy, Tower } from '../types';
import { GENERATION_LABEL, generationOf } from '../lib/bands';
import { cellColor } from '../lib/colors';

const GEN_RANK = { '5G': 4, '4G': 3, '3G': 2, '2G': 1 } as const;

/** Highest technology on a tower, as a short label ("5G", "LTE", …). */
export function topGeneration(t: Tower): string {
  let best: keyof typeof GEN_RANK = '2G';
  for (const c of t.cells) {
    const g = generationOf(c.tech);
    if (GEN_RANK[g] > GEN_RANK[best]) best = g;
  }
  return GENERATION_LABEL[best];
}

/** Distinct colours on a tower under the current scheme, most frequent first (max 3). */
export function towerColors(t: Tower, colorBy: ColorBy, slots: Map<string, number>, darkMap: boolean): string[] {
  const counts = new Map<string, number>();
  for (const c of t.cells) {
    const col = cellColor(c, colorBy, slots, darkMap);
    counts.set(col, (counts.get(col) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map((e) => e[0]);
}

export function towerIcon(
  t: Tower,
  colors: string[],
  opts: { selected: boolean; moving: boolean; best?: boolean },
): L.DivIcon {
  const label = topGeneration(t);
  const carriers = new Set(t.cells.map((c) => c.carrierKey)).size;
  const cls = [
    'tw',
    t.positionEstimated && !t.positionOverridden ? 'est' : '',
    opts.selected ? 'sel' : '',
    opts.moving ? 'moving' : '',
    opts.best ? 'best' : '',
  ]
    .filter(Boolean)
    .join(' ');
  const bars = colors.map((c) => `<i style="background:${c}"></i>`).join('');
  const multi = carriers > 1 ? `<small>×${carriers}</small>` : '';
  // The strongest tower carries a text flag as well as a heavier outline, so it never
  // depends on colour alone.
  const flag = opts.best ? '<span class="tw-flag"><span aria-hidden="true">★</span> Strongest</span>' : '';
  return L.divIcon({
    className: 'tw-icon',
    html: `<div class="${cls}">${flag}<span class="tw-bars">${bars}</span><b>${label}</b>${multi}</div>`,
    iconSize: [0, 0],
    iconAnchor: [0, 0],
  });
}

export const observerIcon = (live: boolean) =>
  L.divIcon({
    className: 'obs-icon',
    html: `<div class="obs ${live ? 'live' : ''}" aria-label="Your location"></div>`,
    iconSize: [22, 22],
    iconAnchor: [11, 11],
  });

export const targetIcon = L.divIcon({
  className: 'tgt-icon',
  html: '<div class="tgt"></div>',
  iconSize: [34, 34],
  iconAnchor: [17, 17],
});

export const structureIcon = L.divIcon({
  className: 'st-icon',
  html: '<div class="st" title="Mapped structure (OpenStreetMap)"></div>',
  iconSize: [14, 14],
  iconAnchor: [7, 13],
});
