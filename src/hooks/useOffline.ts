import { useEffect, useRef, useState } from 'preact/hooks';
import type { LatLon } from '../types';
import { listAreas, offlineSupported, onAreasChanged, updateDueAreas, type SavedArea, type UpdatePolicy } from '../lib/offline';
import { nationwide, onNationwideChanged, readNationwide, updateNationwide, type Nationwide } from '../lib/nationwide';
import { keepSurroundings, onViewedTerrainChanged, viewedTerrain } from '../lib/viewed-terrain';
import { installState } from '../lib/install';
import { isNativeApp } from '../lib/platform';
import { isOnline, onReconnect } from '../lib/device';

const HOUR_MS = 60 * 60 * 1000;
/** Waits after an update that failed, one after another; then hourly, as usual. */
const RETRY_MS = [30_000, 2 * 60_000, 10 * 60_000];
/** How far around a search its terrain is kept, km: at least the first, at most the second. */
const SURROUNDINGS_KM = [12, 25];

/** True when the browser asks sites to save data: the app then downloads nothing extra by itself. */
export const dataSaver = () => (navigator as { connection?: { saveData?: boolean } }).connection?.saveData === true;

const online = () => isOnline().catch(() => true);

/** The saved offline areas, kept current. */
export function useSavedAreas(): SavedArea[] {
  const [areas, setAreas] = useState<SavedArea[]>(() => (offlineSupported() ? listAreas() : []));
  useEffect(() => onAreasChanged(() => setAreas(listAreas())), []);
  return areas;
}

/** What this device holds of the towers and masts, kept current. */
export function useNationwide(): Nationwide {
  const [state, setState] = useState(nationwide);
  useEffect(() => onNationwideChanged(() => setState(nationwide())), []);
  return state;
}

/** How much terrain is kept for viewed places, kept current. */
export function useViewedTerrain(): { tiles: number; bytes: number } {
  const [kept, setKept] = useState(() => viewedTerrain());
  useEffect(() => onViewedTerrainChanged(() => setKept(viewedTerrain())), []);
  return kept;
}

/**
 * Keeps every tower and mast on this device, and the saved areas, up to date by the
 * policy: once `ready` (the first search is done, so as not to slow it down), whenever the
 * connection comes back, and hourly while the app stays open. A copy that is recent enough
 * asks nothing of the site. `near` is where the user is.
 */
export function useOfflineUpdates(policy: UpdatePolicy, ready: boolean, near: LatLon): void {
  const at = useRef(near);
  at.current = near;

  useEffect(() => {
    if (!offlineSupported()) return;
    void readNationwide();
    // An installed app may keep its data when storage runs low. A page in a tab does not ask, as some browsers would show a prompt.
    if (isNativeApp() || installState() === 'installed') void navigator.storage?.persist?.().catch(() => false);
  }, []);

  useEffect(() => {
    if (!offlineSupported() || policy === 'manual' || !ready) return;
    const ac = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let running = false;
    let failures = 0;
    const check = async () => {
      if (running || ac.signal.aborted) return;
      running = true;
      clearTimeout(timer);
      let ok = true;
      if (!dataSaver() && (await online())) {
        ok = await updateNationwide(policy, { near: at.current, signal: ac.signal });
        // The areas after the towers: with those here, an area needs none of its own.
        if (ok) await updateDueAreas(policy).catch(() => 0);
      }
      running = false;
      failures = ok ? 0 : failures + 1;
      if (!ac.signal.aborted) timer = setTimeout(check, ok ? HOUR_MS : (RETRY_MS[failures - 1] ?? HOUR_MS));
    };
    void check();
    const stopListening = onReconnect(() => void check());
    return () => {
      ac.abort();
      clearTimeout(timer);
      stopListening();
    };
  }, [policy, ready]);
}

/** Keeps the terrain around the last search on this device, a few seconds after the search is done. */
export function useSurroundings(center: LatLon | null, radiusKm: number, on: boolean): void {
  useEffect(() => {
    if (!on || !center || !offlineSupported()) return;
    const ac = new AbortController();
    const timer = setTimeout(async () => {
      if (dataSaver() || !(await online())) return;
      const km = Math.min(SURROUNDINGS_KM[1], Math.max(SURROUNDINGS_KM[0], radiusKm));
      await keepSurroundings(center, km * 1000, ac.signal).catch(() => 0);
    }, 3000);
    return () => {
      clearTimeout(timer);
      ac.abort();
    };
  }, [center?.lat, center?.lon, radiusKm, on]);
}
