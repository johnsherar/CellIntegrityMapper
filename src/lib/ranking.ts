import type { Cell, Environment, LatLon, Tech, Tower } from '../types';
import { bearingDeg, distanceM } from './geo';
import { DEFAULT_TOWER_HEIGHT_M, defaultFreqMHz, estimateSignal, type SignalEstimate } from './propagation';
import { linkSummary, type LinkStatus, type ProfilePoint } from './link';

export interface TerrainCheck {
  /** Line of sight to the strongest cell's antenna. */
  status: LinkStatus;
  /** Terrain diffraction loss on that path, dB. */
  lossDb: number;
}

export interface RankedTower {
  tower: Tower;
  distanceM: number;
  /** Bearing from the observer to the tower, degrees true. */
  bearing: number;
  best: { cell: Cell; est: SignalEstimate } | null;
  /** Present once the terrain between the observer and this tower has been taken into account. */
  terrain?: TerrainCheck;
}

/**
 * Technology preference when ranking: a usable LTE or 5G cell beats any 3G cell, which
 * beats any 2G cell. A directional antenna is almost always for LTE/5G data, many 2G/3G
 * networks have been switched off, and a signal-bars scale flatters the older
 * technologies (their thresholds are more lenient).
 */
const TECH_TIER: Record<Tech, number> = { NR: 2, LTE: 2, UMTS: 1, CDMA: 1, GSM: 0 };

export interface CellEstimate {
  cell: Cell;
  est: SignalEstimate;
}

/** True when `a` ranks above `b`: newer usable technology, then higher quality, then stronger signal. */
export function beats(a: CellEstimate, b: CellEstimate): boolean {
  const ta = a.est.quality > 0 ? TECH_TIER[a.cell.tech] : -1;
  const tb = b.est.quality > 0 ? TECH_TIER[b.cell.tech] : -1;
  if (ta !== tb) return ta > tb;
  if (a.est.quality !== b.est.quality) return a.est.quality > b.est.quality;
  return a.est.dbm > b.est.dbm;
}

/** Terrain effect on the path to one cell's antenna. */
export function cellTerrain(profile: ProfilePoint[], cell: Cell, tower: Tower, rxHeightM: number): TerrainCheck {
  const txHeight = cell.heightM ?? tower.heightM ?? DEFAULT_TOWER_HEIGHT_M;
  const freq = cell.freqMHz ?? defaultFreqMHz(cell.tech);
  const s = linkSummary(profile, rxHeightM, txHeight, freq);
  return { status: s.status, lossDb: s.diffractionLossDb };
}

/**
 * The cell expected to be strongest at `rx` (receive antenna pointed at the tower).
 * With a terrain `profile` from `rx` to the tower, each cell's terrain loss is included.
 */
export function bestCell(
  t: Tower,
  rx: LatLon,
  env: Environment,
  rxGainDbi: number,
  terrain?: { profile: ProfilePoint[]; rxHeightM: number },
): { cell: Cell; est: SignalEstimate; terrain?: TerrainCheck } | null {
  let best: { cell: Cell; est: SignalEstimate; terrain?: TerrainCheck } | null = null;
  for (const cell of t.cells) {
    const tc = terrain ? cellTerrain(terrain.profile, cell, t, terrain.rxHeightM) : undefined;
    const est = estimateSignal(cell, t, rx, env, rxGainDbi, tc?.lossDb ?? 0);
    if (!best || beats({ cell, est }, best)) best = { cell, est, terrain: tc };
  }
  return best;
}

export function rankTowers(towers: Tower[], rx: LatLon, env: Environment, rxGainDbi: number): RankedTower[] {
  return towers
    .map((tower) => ({
      tower,
      distanceM: distanceM(rx, tower),
      bearing: bearingDeg(rx, tower),
      best: bestCell(tower, rx, env, rxGainDbi),
    }))
    .sort((a, b) => a.distanceM - b.distanceM);
}

/** Re-scores the towers that have a terrain profile (keyed by tower id); others keep their free-terrain estimate. */
export function applyTerrain(
  ranked: RankedTower[],
  profiles: Map<string, ProfilePoint[]>,
  rx: LatLon,
  env: Environment,
  rxGainDbi: number,
  rxHeightM: number,
): RankedTower[] {
  return ranked.map((r) => {
    const profile = profiles.get(r.tower.id);
    if (!profile) return r;
    const b = bestCell(r.tower, rx, env, rxGainDbi, { profile, rxHeightM });
    return { ...r, best: b && { cell: b.cell, est: b.est }, terrain: b?.terrain };
  });
}

/** The tower with the strongest expected signal (ties → nearest). */
export function bestTarget(ranked: RankedTower[]): RankedTower | null {
  let top: RankedTower | null = null;
  for (const r of ranked) {
    if (!r.best) continue;
    if (!top || !top.best || beats(r.best, top.best)) top = r;
    else if (!beats(top.best, r.best) && r.distanceM < top.distanceM) top = r;
  }
  return top ?? ranked[0] ?? null;
}

/** Towers strongest first (ties → nearest); towers with no estimate last. */
export function bySignal(ranked: RankedTower[]): RankedTower[] {
  return [...ranked].sort((a, b) => {
    if (!a.best || !b.best) return a.best ? -1 : b.best ? 1 : a.distanceM - b.distanceM;
    if (beats(a.best, b.best)) return -1;
    if (beats(b.best, a.best)) return 1;
    return a.distanceM - b.distanceM;
  });
}

export interface CandidateOptions {
  /** Check at least this many of the strongest towers (so their figures include terrain). */
  min: number;
  /** Never check more than this many towers per location. */
  max: number;
  /** Towers per round of elevation requests. */
  batch: number;
}

/**
 * Which towers' terrain to check next. Terrain can only weaken a signal (and so never
 * lifts a tower's rank), so the free-terrain estimate is an upper bound. Candidates are
 * taken strongest first; once the best terrain-checked tower beats the next unchecked
 * tower's upper bound, no unchecked tower can win and the search stops.
 *
 * `baseline` holds free-terrain estimates, `adjusted` the same towers with terrain
 * applied where it is known, and `checked` the ids already done (or failed).
 */
export function terrainCandidates(
  baseline: RankedTower[],
  adjusted: RankedTower[],
  checked: Set<string>,
  opts: CandidateOptions,
): string[] {
  const bestChecked = bestTarget(adjusted.filter((r) => checked.has(r.tower.id) && r.terrain && r.best));
  let done = baseline.filter((r) => checked.has(r.tower.id)).length;
  const picks: string[] = [];
  for (const r of bySignal(baseline)) {
    if (!r.best || r.best.est.quality <= 0) break;
    if (checked.has(r.tower.id)) continue;
    if (done >= opts.max || picks.length >= opts.batch) break;
    if (done >= opts.min && bestChecked?.best && !beats(r.best, bestChecked.best)) break;
    picks.push(r.tower.id);
    done++;
  }
  return picks;
}
