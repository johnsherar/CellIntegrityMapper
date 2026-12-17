import type { Cell, Environment, LatLon, Tower } from '../types';
import { bearingDeg, distanceM } from './geo';
import { estimateSignal, type SignalEstimate } from './propagation';

export interface RankedTower {
  tower: Tower;
  distanceM: number;
  /** Bearing from the observer to the tower, degrees true. */
  bearing: number;
  best: { cell: Cell; est: SignalEstimate } | null;
}

/** The cell expected to be strongest at `rx` (receive antenna pointed at the tower). */
export function bestCell(t: Tower, rx: LatLon, env: Environment, rxGainDbi: number): { cell: Cell; est: SignalEstimate } | null {
  let best: { cell: Cell; est: SignalEstimate } | null = null;
  for (const cell of t.cells) {
    const est = estimateSignal(cell, t, rx, env, rxGainDbi);
    if (!best || est.quality > best.est.quality || (est.quality === best.est.quality && est.dbm > best.est.dbm)) {
      best = { cell, est };
    }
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

/** The tower with the strongest expected signal (ties → nearest). */
export function bestTarget(ranked: RankedTower[]): RankedTower | null {
  let top: RankedTower | null = null;
  for (const r of ranked) {
    const q = r.best?.est.quality ?? 0;
    const tq = top?.best?.est.quality ?? -1;
    if (q > tq || (q === tq && top && r.distanceM < top.distanceM)) top = r;
  }
  return top;
}
