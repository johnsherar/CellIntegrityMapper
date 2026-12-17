import { describe, expect, it } from 'vitest';
import type { Cell } from '../../src/types';
import { destination } from '../../src/lib/geo';
import {
  barsFromQuality,
  earthBulgeM,
  elevationAngleDeg,
  estimateRangeM,
  estimateSignal,
  fresnelRadiusM,
  fsplAt1m,
  sectorGainDb,
} from '../../src/lib/propagation';

const tower = { lat: 40, lon: -105 };

function cell(partial: Partial<Cell>): Cell {
  return {
    id: 'c',
    towerId: 't',
    tech: 'LTE',
    mcc: 1,
    mnc: 1,
    carrier: 'X',
    carrierKey: 'x',
    rangeM: 3000,
    ...partial,
  };
}

describe('path loss primitives', () => {
  it('free-space loss at 1 m', () => {
    expect(fsplAt1m(2400)).toBeCloseTo(40.05, 1);
  });
  it('sector pattern: 3 dB at half beamwidth, capped at front-to-back', () => {
    expect(sectorGainDb(0, 65)).toBeCloseTo(0);
    expect(sectorGainDb(32.5, 65)).toBeCloseTo(-3);
    expect(sectorGainDb(180, 65)).toBe(-25);
  });
});

describe('range estimates', () => {
  it('lower bands reach further', () => {
    const r600 = estimateRangeM('NR', 617);
    const r1900 = estimateRangeM('LTE', 1900);
    const r28g = estimateRangeM('NR', 28000);
    expect(r600).toBeGreaterThan(r1900);
    expect(r1900).toBeGreaterThan(r28g);
    expect(r28g).toBeLessThan(1000);
  });
  it('rural beats urban', () => {
    expect(estimateRangeM('LTE', 700, 'rural')).toBeGreaterThan(estimateRangeM('LTE', 700, 'urban'));
  });
});

describe('estimateSignal', () => {
  const c = cell({ azimuth: 90, beamwidth: 65, freqMHz: 739 });
  it('is stronger on boresight than behind the sector', () => {
    const front = estimateSignal(c, tower, destination(tower, 90, 2000), 'suburban');
    const back = estimateSignal(c, tower, destination(tower, 270, 2000), 'suburban');
    expect(front.dbm - back.dbm).toBeCloseTo(25, 1);
    expect(front.inMainLobe).toBe(true);
    expect(back.inMainLobe).toBe(false);
    expect(front.offAxisDeg).toBeCloseTo(0, 1);
  });
  it('gets weaker with distance and adds receive gain', () => {
    const near = estimateSignal(c, tower, destination(tower, 90, 500), 'suburban');
    const far = estimateSignal(c, tower, destination(tower, 90, 5000), 'suburban');
    expect(near.dbm).toBeGreaterThan(far.dbm);
    const yagi = estimateSignal(c, tower, destination(tower, 90, 5000), 'suburban', 12);
    expect(yagi.dbm - far.dbm).toBeCloseTo(12, 6);
  });
  it('treats omni cells as in-lobe everywhere', () => {
    const omni = cell({ azimuth: null });
    expect(estimateSignal(omni, tower, destination(tower, 200, 800), 'urban').inMainLobe).toBe(true);
  });
  it('maps quality to bars', () => {
    expect(barsFromQuality(0)).toBe(0);
    expect(barsFromQuality(0.1)).toBe(1);
    expect(barsFromQuality(1)).toBe(4);
  });
});

describe('link geometry', () => {
  it('first Fresnel radius at the midpoint of a 10 km 2.4 GHz link ≈ 17.7 m', () => {
    expect(fresnelRadiusM(5000, 5000, 2400)).toBeCloseTo(17.7, 0);
  });
  it('earth bulge at the midpoint of a 20 km path ≈ 5.9 m (k = 4/3)', () => {
    expect(earthBulgeM(10000, 10000)).toBeCloseTo(5.89, 1);
  });
  it('elevation angle looks up at a taller tower and dips with curvature', () => {
    expect(elevationAngleDeg(0, 100, 1000)).toBeCloseTo(5.71, 1);
    expect(elevationAngleDeg(10, 10, 30000)).toBeLessThan(0);
  });
});
