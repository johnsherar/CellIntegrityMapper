/**
 * Physical masts and communication towers mapped in OpenStreetMap, via the Overpass API.
 * Crowd-sourced cell positions are estimates; a mapped structure nearby is often the real
 * tower, so the app offers to snap an estimated tower onto it.
 */
import type { LatLon, Structure } from '../types';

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

export async function loadStructures(c: LatLon, radiusM: number, signal?: AbortSignal): Promise<Structure[]> {
  const body = new URLSearchParams({ data: overpassQuery(c, radiusM) });
  let lastErr: unknown;
  for (const url of ENDPOINTS) {
    try {
      const res = await fetch(url, { method: 'POST', body, signal });
      if (!res.ok) throw new Error(`Overpass HTTP ${res.status}`);
      return parseOverpass(await res.json());
    } catch (e) {
      if ((e as Error).name === 'AbortError') throw e;
      lastErr = e;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Overpass unavailable');
}
