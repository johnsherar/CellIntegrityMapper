import { useEffect, useState } from 'preact/hooks';
import { listAreas, offlineSupported, onAreasChanged, updateDueAreas, type SavedArea, type UpdatePolicy } from '../lib/offline';
import { isOnline, onReconnect } from '../lib/device';

const HOUR_MS = 60 * 60 * 1000;

/** The saved offline areas, kept current. */
export function useSavedAreas(): SavedArea[] {
  const [areas, setAreas] = useState<SavedArea[]>(() => (offlineSupported() ? listAreas() : []));
  useEffect(() => onAreasChanged(() => setAreas(listAreas())), []);
  return areas;
}

/**
 * Brings saved areas up to date by the policy: when the app opens, whenever the
 * connection comes back, and hourly while it stays open. True while it works.
 */
export function useOfflineAutoUpdate(policy: UpdatePolicy): boolean {
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!offlineSupported() || policy === 'manual') return;
    let running = false;
    let stopped = false;
    const check = async () => {
      const saveData = (navigator as { connection?: { saveData?: boolean } }).connection?.saveData;
      if (running || stopped || saveData || !listAreas().length) return;
      running = true;
      if (!(await isOnline().catch(() => true))) {
        running = false;
        return;
      }
      setBusy(true);
      try {
        await updateDueAreas(policy);
      } catch {
        // No connection after all: the next check tries again.
      } finally {
        running = false;
        if (!stopped) setBusy(false);
      }
    };
    void check();
    const timer = setInterval(check, HOUR_MS);
    const stopListening = onReconnect(() => void check());
    return () => {
      stopped = true;
      clearInterval(timer);
      stopListening();
    };
  }, [policy]);
  return busy;
}
