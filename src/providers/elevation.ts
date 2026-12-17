/**
 * Terrain elevation from the Open-Meteo Elevation API (Copernicus GLO-90 DEM, ~90 m
 * resolution, up to 100 points per request). The DEM is bare earth: buildings and trees
 * are not included.
 */
import type { LatLon } from '../types';
import { distanceM, interpolate } from '../lib/geo';

const API = 'https://api.open-meteo.com/v1/elevation';
const cache = new Map<string, number>();
const key = (p: LatLon) => `${p.lat.toFixed(4)},${p.lon.toFixed(4)}`;

export async function elevations(points: LatLon[], signal?: AbortSignal): Promise<number[]> {
  const missing = points.filter((p) => !cache.has(key(p)));
  for (let i = 0; i < missing.length; i += 100) {
    const chunk = missing.slice(i, i + 100);
    const url = `${API}?latitude=${chunk.map((p) => p.lat.toFixed(5)).join(',')}&longitude=${chunk
      .map((p) => p.lon.toFixed(5))
      .join(',')}`;
    const res = await fetch(url, { signal });
    if (!res.ok) throw new Error(`Elevation service error (HTTP ${res.status}).`);
    const body = (await res.json()) as { elevation?: number[] };
    if (!body.elevation || body.elevation.length !== chunk.length) throw new Error('Elevation service returned no data.');
    chunk.forEach((p, j) => cache.set(key(p), body.elevation![j]));
  }
  return points.map((p) => cache.get(key(p)) ?? 0);
}

export interface ProfileSample extends LatLon {
  distM: number;
  elevM: number;
}

/** Terrain profile along the great circle from `a` to `b`, `n` samples including both ends. */
export async function terrainProfile(a: LatLon, b: LatLon, n = 100, signal?: AbortSignal): Promise<ProfileSample[]> {
  const total = distanceM(a, b);
  const pts = Array.from({ length: n }, (_, i) => interpolate(a, b, i / (n - 1)));
  const elev = await elevations(pts, signal);
  return pts.map((p, i) => ({ ...p, distM: (total * i) / (n - 1), elevM: elev[i] }));
}
