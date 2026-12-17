/**
 * Terrain elevation from the Open-Meteo Elevation API (Copernicus GLO-90, ~90 m
 * resolution, up to 100 points per request). GLO-90 is a surface model, so large
 * forests and dense city blocks partly show up in it, but individual buildings and
 * trees are averaged away.
 */
import type { LatLon } from '../types';
import { distanceM, interpolate } from '../lib/geo';

const API = 'https://api.open-meteo.com/v1/elevation';
const CHUNK = 100;
const CONCURRENCY = 3;
const cache = new Map<string, number>();
const key = (p: LatLon) => `${p.lat.toFixed(4)},${p.lon.toFixed(4)}`;

async function fetchChunk(chunk: LatLon[], signal?: AbortSignal): Promise<void> {
  const url = `${API}?latitude=${chunk.map((p) => p.lat.toFixed(5)).join(',')}&longitude=${chunk
    .map((p) => p.lon.toFixed(5))
    .join(',')}`;
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`Elevation service error (HTTP ${res.status}).`);
  const body = (await res.json()) as { elevation?: number[] };
  if (!body.elevation || body.elevation.length !== chunk.length) throw new Error('Elevation service returned no data.');
  chunk.forEach((p, j) => cache.set(key(p), body.elevation![j]));
}

/** Elevations (m) for any number of points; cached, de-duplicated, fetched 100 at a time. */
export async function elevations(points: LatLon[], signal?: AbortSignal): Promise<number[]> {
  const missing = new Map<string, LatLon>();
  for (const p of points) {
    const k = key(p);
    if (!cache.has(k) && !missing.has(k)) missing.set(k, p);
  }
  const list = [...missing.values()];
  const chunks: LatLon[][] = [];
  for (let i = 0; i < list.length; i += CHUNK) chunks.push(list.slice(i, i + CHUNK));
  let next = 0;
  const worker = async () => {
    while (next < chunks.length) await fetchChunk(chunks[next++], signal);
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, chunks.length) }, worker));
  return points.map((p) => cache.get(key(p)) ?? 0);
}

export interface ProfileSample extends LatLon {
  distM: number;
  elevM: number;
}

/** Samples for a terrain profile of a given length: about one per 75 m (the model is 90 m), 24–100. */
export function profileSampleCount(distM: number): number {
  return Math.min(100, Math.max(24, Math.round(distM / 75)));
}

function samplePoints(a: LatLon, b: LatLon, n: number): LatLon[] {
  return Array.from({ length: n }, (_, i) => interpolate(a, b, i / (n - 1)));
}

/** Terrain profile along the great circle from `a` to `b`, `n` samples including both ends. */
export async function terrainProfile(a: LatLon, b: LatLon, n = profileSampleCount(distanceM(a, b)), signal?: AbortSignal): Promise<ProfileSample[]> {
  return (await terrainProfiles(a, [b], signal, n))[0];
}

/**
 * Profiles from `a` to each of `targets` in one batch of elevation requests. `n` fixes
 * the sample count; by default it follows each path's length.
 */
export async function terrainProfiles(a: LatLon, targets: LatLon[], signal?: AbortSignal, n?: number): Promise<ProfileSample[][]> {
  const paths = targets.map((b) => {
    const total = distanceM(a, b);
    const count = n ?? profileSampleCount(total);
    return { total, count, pts: samplePoints(a, b, count) };
  });
  const elev = await elevations(
    paths.flatMap((p) => p.pts),
    signal,
  );
  let offset = 0;
  return paths.map(({ total, count, pts }) => {
    const out = pts.map((p, i) => ({ ...p, distM: (total * i) / (count - 1), elevM: elev[offset + i] }));
    offset += count;
    return out;
  });
}
