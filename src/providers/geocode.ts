/**
 * Address search with OpenStreetMap Nominatim. The public instance's policy allows at most
 * one request per second and forbids search-as-you-type, so we only search on submit.
 */
import type { LatLon } from '../types';

export interface Place extends LatLon {
  label: string;
  type?: string;
  /** From the app's built-in list of US places (providers/places.ts), not the address search. */
  local?: boolean;
}

const NOMINATIM = 'https://nominatim.openstreetmap.org';
let lastRequest = 0;

async function politeFetch(url: string, signal?: AbortSignal): Promise<Response> {
  const wait = lastRequest + 1100 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastRequest = Date.now();
  return fetch(url, { signal, headers: { Accept: 'application/json' } });
}

export async function searchPlaces(query: string, signal?: AbortSignal): Promise<Place[]> {
  const url = `${NOMINATIM}/search?format=jsonv2&limit=6&addressdetails=0&q=${encodeURIComponent(query)}`;
  const res = await politeFetch(url, signal);
  if (!res.ok) throw new Error(`Address search failed (HTTP ${res.status}).`);
  const rows = (await res.json()) as { lat: string; lon: string; display_name: string; type?: string }[];
  return rows.map((r) => ({ lat: Number(r.lat), lon: Number(r.lon), label: r.display_name, type: r.type }));
}

export async function reverseGeocode(p: LatLon, signal?: AbortSignal): Promise<string | null> {
  const url = `${NOMINATIM}/reverse?format=jsonv2&zoom=17&lat=${p.lat}&lon=${p.lon}`;
  try {
    const res = await politeFetch(url, signal);
    if (!res.ok) return null;
    const r = (await res.json()) as { display_name?: string };
    return r.display_name ?? null;
  } catch {
    return null;
  }
}
