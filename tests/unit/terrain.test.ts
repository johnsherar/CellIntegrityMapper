import { describe, expect, it } from 'vitest';
import type { Cell, Tower } from '../../src/types';
import { analyzeLink, bullingtonLossDb, knifeEdgeLossDb, linkSummary, type ProfilePoint } from '../../src/lib/link';
import { estimateSignal } from '../../src/lib/propagation';
import { applyTerrain, bestTarget, bySignal, rankTowers, terrainCandidates } from '../../src/lib/ranking';
import { destination } from '../../src/lib/geo';

/** 10 km profile sampled every km, flat at sea level, with an optional ridge at 5 km. */
function ridgeProfile(ridgeM: number, km = 10): ProfilePoint[] {
  return Array.from({ length: km + 1 }, (_, i) => ({ distM: i * 1000, elevM: i === km / 2 ? ridgeM : 0 }));
}

describe('knife-edge diffraction', () => {
  it('matches ITU-R P.526 J(ν) reference points', () => {
    expect(knifeEdgeLossDb(-1)).toBe(0);
    expect(knifeEdgeLossDb(0)).toBeCloseTo(6.03, 1); // grazing edge ≈ 6 dB
    expect(knifeEdgeLossDb(1)).toBeCloseTo(13.9, 0);
    expect(knifeEdgeLossDb(2.4)).toBeCloseTo(20.5, 0);
  });
});

describe('Bullington terrain loss', () => {
  it('is zero over flat ground with clear line of sight', () => {
    expect(bullingtonLossDb(ridgeProfile(0), 30, 30, 1000)).toBe(0);
  });

  it('matches a hand calculation for a single ridge beyond the line of sight', () => {
    // a = b = 10 m, 30 m ridge at mid-path, 1 GHz: ν ≈ 1.109, J ≈ 14.6 dB, + correction ≈ 9.3 dB.
    const loss = bullingtonLossDb(ridgeProfile(30), 10, 10, 1000);
    expect(loss).toBeGreaterThan(23.6);
    expect(loss).toBeLessThan(24.2);
  });

  it('grows with obstacle height and frequency, and is symmetric', () => {
    const grazing = bullingtonLossDb(ridgeProfile(8), 10, 10, 1000);
    const blocked = bullingtonLossDb(ridgeProfile(30), 10, 10, 1000);
    const higher = bullingtonLossDb(ridgeProfile(80), 10, 10, 1000);
    expect(grazing).toBeGreaterThan(0);
    expect(blocked).toBeGreaterThan(grazing);
    expect(higher).toBeGreaterThan(blocked);
    expect(bullingtonLossDb(ridgeProfile(30), 10, 10, 3500)).toBeGreaterThan(blocked);
    const asym = ridgeProfile(30).map((p, i) => ({ ...p, elevM: i === 3 ? 25 : p.elevM }));
    const rev = [...asym].reverse().map((p) => ({ ...p, distM: 10_000 - p.distM }));
    expect(bullingtonLossDb(asym, 5, 40, 1900)).toBeCloseTo(bullingtonLossDb(rev, 40, 5, 1900), 6);
  });

  it('feeds the same loss into the full link analysis', () => {
    const p = ridgeProfile(30);
    const link = analyzeLink(p, 10, 10, 1000);
    expect(link.status).toBe('blocked');
    expect(link.diffractionLossDb).toBeCloseTo(bullingtonLossDb(p, 10, 10, 1000), 9);
  });

  it('summarises line-of-sight status like the full analysis', () => {
    for (const [ridge, a, b] of [
      [0, 30, 30],
      [8, 10, 10],
      [30, 10, 10],
    ] as const) {
      const p = ridgeProfile(ridge);
      const s = linkSummary(p, a, b, 1000);
      const full = analyzeLink(p, a, b, 1000);
      expect(s.status).toBe(full.status);
      expect(s.diffractionLossDb).toBeCloseTo(full.diffractionLossDb, 9);
    }
    expect(linkSummary(ridgeProfile(8), 10, 10, 1000).status).toBe('fresnel');
  });
});

describe('terrain-aware ranking', () => {
  const rx = { lat: 40, lon: -105 };
  const cell = (id: string, towerId: string, p: Partial<Cell> = {}): Cell => ({
    id,
    towerId,
    tech: 'LTE',
    mcc: 1,
    mnc: 1,
    carrier: 'A',
    carrierKey: 'a',
    rangeM: 5000,
    freqMHz: 1900,
    heightM: 30,
    ...p,
  });
  const tower = (id: string, bearing: number, distM: number, cells: Cell[]): Tower => ({
    id,
    source: 'demo',
    ...destination(rx, bearing, distM),
    positionEstimated: false,
    cells,
  });
  // North tower is closer and its sector faces the observer; east tower is farther and omni.
  const north = tower('north', 0, 2000, [cell('n1', 'north', { azimuth: 180, beamwidth: 65 })]);
  const east = tower('east', 90, 2600, [cell('e1', 'east', { azimuth: null })]);
  const far = tower('far', 200, 5000, [cell('f1', 'far', { azimuth: 20, beamwidth: 65 })]);
  const flat = (distM: number): ProfilePoint[] => Array.from({ length: 21 }, (_, i) => ({ distM: (distM * i) / 20, elevM: 1600 }));
  const hill = (distM: number): ProfilePoint[] =>
    flat(distM).map((p, i) => ({ ...p, elevM: i === 10 ? 1700 : p.elevM }));

  it('picks the free-terrain winner without profiles', () => {
    const ranked = rankTowers([north, east, far], rx, 'suburban', 0);
    expect(bestTarget(ranked)?.tower.id).toBe('north');
  });

  it('lets a hill between the observer and the nearest tower hand the win to another', () => {
    const ranked = rankTowers([north, east, far], rx, 'suburban', 0);
    const profiles = new Map([
      ['north', hill(2000)],
      ['east', flat(2600)],
    ]);
    const adjusted = applyTerrain(ranked, profiles, rx, 'suburban', 0, 3);
    const n = adjusted.find((r) => r.tower.id === 'north')!;
    const e = adjusted.find((r) => r.tower.id === 'east')!;
    expect(n.terrain?.status).toBe('blocked');
    expect(n.terrain!.lossDb).toBeGreaterThan(20);
    expect(n.best!.est.dbm).toBeCloseTo(estimateSignal(north.cells[0], north, rx, 'suburban', 0).dbm - n.terrain!.lossDb, 6);
    expect(e.terrain).toEqual({ status: 'clear', lossDb: 0 });
    expect(adjusted.find((r) => r.tower.id === 'far')!.terrain).toBeUndefined();
    expect(bestTarget(adjusted)?.tower.id).toBe('east');
    expect(bySignal(adjusted)[0].tower.id).toBe('east');
  });

  it('ranks a usable LTE/5G cell above stronger 3G and 2G cells', () => {
    const legacy = tower('legacy', 300, 900, [
      cell('g1', 'legacy', { tech: 'GSM', freqMHz: 900, azimuth: null }),
      cell('u1', 'legacy', { tech: 'UMTS', freqMHz: 2100, azimuth: null }),
    ]);
    const mixed = tower('mixed', 120, 2400, [
      cell('m1', 'mixed', { tech: 'GSM', freqMHz: 900, azimuth: null }),
      cell('m2', 'mixed', { tech: 'NR', freqMHz: 3500, azimuth: null }),
    ]);
    const ranked = rankTowers([legacy, mixed], rx, 'suburban', 0);
    const m = ranked.find((r) => r.tower.id === 'mixed')!;
    const l = ranked.find((r) => r.tower.id === 'legacy')!;
    // The legacy tower has more bars, but the 5G cell wins, and it is the mixed tower's shown cell.
    expect(l.best!.est.quality).toBeGreaterThan(m.best!.est.quality);
    expect(m.best!.cell.tech).toBe('NR');
    expect(l.best!.cell.tech).toBe('UMTS');
    expect(bestTarget(ranked)?.tower.id).toBe('mixed');
    // With no usable LTE/5G anywhere, 3G beats 2G.
    const only2g = tower('only2g', 10, 300, [cell('x1', 'only2g', { tech: 'GSM', freqMHz: 900, azimuth: null })]);
    expect(bestTarget(rankTowers([legacy, only2g], rx, 'suburban', 0))?.tower.id).toBe('legacy');
  });

  it('checks towers strongest first and stops once the winner is certain', () => {
    const towers = [north, east, far];
    const baseline = rankTowers(towers, rx, 'suburban', 0);
    const opts = { min: 1, max: 10, batch: 1 };
    // Nothing checked yet: the strongest free-terrain tower comes first.
    expect(terrainCandidates(baseline, baseline, new Set(), opts)).toEqual(['north']);
    // North checked and clear: nothing unchecked can beat it, so stop.
    const clearNorth = applyTerrain(baseline, new Map([['north', flat(2000)]]), rx, 'suburban', 0, 3);
    expect(terrainCandidates(baseline, clearNorth, new Set(['north']), opts)).toEqual([]);
    // North blocked by a hill: the next-strongest tower must be checked too.
    const blockedNorth = applyTerrain(baseline, new Map([['north', hill(2000)]]), rx, 'suburban', 0, 3);
    expect(terrainCandidates(baseline, blockedNorth, new Set(['north']), opts)).toEqual(['east']);
    // The minimum and maximum are respected.
    expect(terrainCandidates(baseline, clearNorth, new Set(['north']), { min: 3, max: 10, batch: 5 })).toHaveLength(2);
    expect(terrainCandidates(baseline, baseline, new Set(), { min: 3, max: 2, batch: 5 })).toHaveLength(2);
  });
});
