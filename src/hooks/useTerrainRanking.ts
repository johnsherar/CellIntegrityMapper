import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Environment, LatLon, Tower } from '../types';
import type { ProfilePoint } from '../lib/link';
import { applyTerrain, bestTarget, terrainCandidates, type CandidateOptions, type RankedTower } from '../lib/ranking';
import { onReconnect } from '../lib/device';
import { terrainProfiles } from '../providers/elevation';

export type TerrainPhase = 'checking' | 'done' | 'unavailable';

export interface TerrainRanking {
  /** Towers with terrain applied where it has been checked (same order as the input). */
  ranked: RankedTower[];
  best: RankedTower | null;
  phase: TerrainPhase;
  /** How many of the towers have had their terrain checked. */
  checked: number;
  /** How many more should have been, but their terrain could not be loaded. */
  missing: number;
  /** Terrain profiles from the observer, by tower id, for the towers checked so far. */
  profiles: Map<string, ProfilePoint[]>;
}

const OPTIONS: CandidateOptions = { min: 8, max: 20, batch: 8 };

/**
 * Adds terrain to the tower ranking: fetches elevation profiles from the observer to the
 * most promising towers (strongest first, stopping once the winner is certain) and
 * re-scores them with terrain diffraction loss.
 */
export function useTerrainRanking(
  baseline: RankedTower[],
  observer: LatLon,
  env: Environment,
  rxGainDbi: number,
  rxHeightM: number,
): TerrainRanking {
  // Profiles by "observer|tower" position; null marks terrain that could not be loaded.
  const cache = useRef(new Map<string, ProfilePoint[] | null>());
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failedAt, setFailedAt] = useState<string | null>(null);
  const inflight = useRef<{ at: string; ac: AbortController } | null>(null);
  const obsKey = `${observer.lat.toFixed(4)},${observer.lon.toFixed(4)}`;
  const keyFor = (t: Tower) => `${obsKey}|${t.lat.toFixed(5)},${t.lon.toFixed(5)}`;

  const { profiles, checkedIds } = useMemo(() => {
    const profiles = new Map<string, ProfilePoint[]>();
    const checkedIds = new Set<string>();
    for (const r of baseline) {
      const k = keyFor(r.tower);
      if (!cache.current.has(k)) continue;
      checkedIds.add(r.tower.id);
      const p = cache.current.get(k);
      if (p) profiles.set(r.tower.id, p);
    }
    return { profiles, checkedIds };
  }, [baseline, obsKey, version]);

  const ranked = useMemo(
    () => applyTerrain(baseline, profiles, observer, env, rxGainDbi, rxHeightM),
    [baseline, profiles, observer, env, rxGainDbi, rxHeightM],
  );
  const best = useMemo(() => bestTarget(ranked), [ranked]);

  useEffect(() => {
    if (busy || failedAt === obsKey) return;
    const ids = terrainCandidates(baseline, ranked, checkedIds, OPTIONS);
    if (!ids.length) return;
    const towers = ids.map((id) => baseline.find((r) => r.tower.id === id)!.tower);
    const keys = towers.map(keyFor);
    const at = obsKey;
    const ac = new AbortController();
    inflight.current = { at, ac };
    setBusy(true);
    terrainProfiles(observer, towers, ac.signal)
      .then((profs) => profs.forEach((p, i) => cache.current.set(keys[i], p)))
      .catch(() => {
        if (ac.signal.aborted) return; // the observer moved on; nothing to record
        keys.forEach((k) => cache.current.set(k, null));
        setFailedAt(at);
      })
      .finally(() => {
        if (inflight.current?.ac === ac) inflight.current = null;
        setBusy(false);
        setVersion((v) => v + 1);
      });
  }, [baseline, ranked, checkedIds, busy, failedAt, obsKey]);

  // A new location makes the profiles in flight useless.
  useEffect(() => {
    if (inflight.current && inflight.current.at !== obsKey) inflight.current.ac.abort();
  }, [obsKey]);
  useEffect(() => () => inflight.current?.ac.abort(), []);

  // Back in reach of a signal: try the terrain that could not be loaded again.
  useEffect(
    () =>
      onReconnect(() => {
        for (const [k, p] of cache.current) if (!p) cache.current.delete(k);
        setFailedAt(null);
        setVersion((v) => v + 1);
      }),
    [],
  );

  const phase: TerrainPhase = busy ? 'checking' : failedAt === obsKey && profiles.size === 0 ? 'unavailable' : 'done';
  return { ranked, best, phase, checked: profiles.size, missing: checkedIds.size - profiles.size, profiles };
}
