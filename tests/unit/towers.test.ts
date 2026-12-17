import { describe, expect, it } from 'vitest';
import { decodeCellId } from '../../src/lib/cellid';
import { bearingDeg, destination, distanceM } from '../../src/lib/geo';
import { groupMeasuredCells, mergeSites, type MeasuredCell, type Site } from '../../src/lib/towers';
import type { Cell } from '../../src/types';
import { carrierName } from '../../src/lib/operators';

describe('decodeCellId', () => {
  it('splits LTE ECI into eNB + cell', () => {
    expect(decodeCellId('LTE', 123456 * 256 + 3)).toEqual({ siteId: 123456, sector: 3 });
  });
  it('splits NR NCI with a 24-bit gNB id', () => {
    expect(decodeCellId('NR', 1234567 * 4096 + 401)).toEqual({ siteId: 1234567, sector: 401 });
  });
  it('uses the last digit as the GSM sector', () => {
    expect(decodeCellId('GSM', 12343)).toEqual({ siteId: 1234, sector: 3 });
  });
});

describe('carrierName', () => {
  it('resolves real and demo networks', () => {
    expect(carrierName(310, 260)).toBe('T-Mobile');
    expect(carrierName(311, 480)).toBe('Verizon');
    expect(carrierName(1, 2)).toBe('Beacon Wireless (demo)');
    expect(carrierName(998, 12)).toBe('MCC 998 / MNC 12');
  });
});

describe('groupMeasuredCells', () => {
  const site = { lat: 39.75, lon: -104.99 };
  const enb = 54321;
  const sectors: MeasuredCell[] = [0, 120, 240].map((az, i) => ({
    ...destination(site, az, 400),
    tech: 'LTE',
    mcc: 310,
    mnc: 410,
    area: 100,
    cid: enb * 256 + i + 1,
    rangeM: 1500,
    samples: 20,
  }));

  it('places the tower at the centre of its sectors and infers azimuths', () => {
    const towers = groupMeasuredCells(sectors, 'opencellid');
    expect(towers).toHaveLength(1);
    const t = towers[0];
    expect(distanceM(t, site)).toBeLessThan(5);
    expect(t.positionEstimated).toBe(true);
    const az = t.cells.map((c) => c.azimuth).sort((a, b) => (a as number) - (b as number));
    expect(az).toEqual([0, 120, 240]);
    expect(t.cells.every((c) => c.azimuthEstimated && c.beamwidth === 65)).toBe(true);
    expect(t.cells.every((c) => c.carrier === 'AT&T' && c.towerId === t.id)).toBe(true);
  });

  it('merges a nearby NR site of the same carrier but not other carriers', () => {
    const nr: MeasuredCell = { ...destination(site, 45, 60), tech: 'NR', mcc: 310, mnc: 410, cid: 777 * 4096 + 1, rangeM: 900 };
    const other: MeasuredCell = { ...destination(site, 45, 60), tech: 'LTE', mcc: 311, mnc: 480, cid: 999 * 256 + 1, rangeM: 900 };
    const towers = groupMeasuredCells([...sectors, nr, other], 'opencellid');
    expect(towers).toHaveLength(2);
    const att = towers.find((t) => t.cells[0].carrier === 'AT&T')!;
    expect(att.cells.map((c) => c.tech)).toContain('NR');
  });

  it('treats a lone cell as omni at its centroid', () => {
    const lone: MeasuredCell = { lat: 39.8, lon: -105.1, tech: 'GSM', mcc: 310, mnc: 410, area: 5, cid: 4321, rangeM: 2500 };
    const [t] = groupMeasuredCells([lone], 'opencellid');
    expect(t.lat).toBe(39.8);
    expect(t.cells[0].azimuth).toBeUndefined();
    expect(t.cells[0].rangeM).toBe(2500);
  });

  it('drops duplicate records', () => {
    expect(groupMeasuredCells([...sectors, ...sectors], 'opencellid')[0].cells).toHaveLength(3);
  });

  it('keeps sector bearings pointing outward from the tower', () => {
    const [t] = groupMeasuredCells(sectors, 'opencellid');
    for (const c of t.cells) {
      expect(Math.round(bearingDeg(t, c.measuredAt!)) % 360).toBe(c.azimuth);
    }
  });
});

const DENVER_C = { lat: 39.7392, lon: -104.9903 };

describe('mergeSites', () => {
  /** Deterministic pseudo-random numbers. */
  function rng(seed: number) {
    return () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /** Clusters of sites (several carriers, some within merging distance) around `center`. */
  function sites(center: { lat: number; lon: number }, seed: number): Site[] {
    const rnd = rng(seed);
    const out: Site[] = [];
    for (let k = 0; k < 400; k++) {
      const hub = destination(center, rnd() * 360, rnd() * 20_000);
      for (let j = 0; j < 1 + Math.floor(rnd() * 4); j++) {
        const p = destination(hub, rnd() * 360, rnd() * 260);
        const carrierKey = ['att', 'verizon', 'tmobile'][Math.floor(rnd() * 3)];
        const n = 1 + Math.floor(rnd() * 3);
        const cells: Cell[] = Array.from({ length: n }, (_, i) => ({
          id: `c${k}-${j}-${i}`,
          towerId: '',
          tech: 'LTE',
          mcc: 310,
          mnc: 410,
          carrier: carrierKey,
          carrierKey,
          rangeM: 1000,
        }));
        out.push({ key: `s${k}-${j}`, carrierKey, lat: p.lat, lon: p.lon, cells, accuracyM: 100 + rnd() * 400 });
      }
    }
    return out;
  }

  it('finds the same towers with the grid index as with a full scan', () => {
    // Mid-latitudes, the 47.6° band where one grid column is just enough, and the far north.
    for (const [i, center] of [DENVER_C, { lat: 47.58, lon: -122.3 }, { lat: 64.84, lon: -147.72 }, { lat: -33.87, lon: 151.21 }].entries()) {
      const input = sites(center, i + 1);
      const fast = mergeSites(structuredClone(input), 'opencellid');
      const slow = mergeSites(structuredClone(input), 'opencellid', false);
      expect(fast.length).toBeLessThan(input.length); // some sites did merge
      expect(fast).toEqual(slow);
    }
  });

  it('groups a large area quickly', () => {
    const cells: MeasuredCell[] = [];
    const rnd = rng(7);
    for (let s = 0; s < 20_000; s++) {
      const at = destination(DENVER_C, rnd() * 360, rnd() * 50_000);
      for (let c = 1; c <= 3; c++) cells.push({ tech: 'LTE', mcc: 310, mnc: [410, 260][s % 2], area: 1, cid: s * 256 + c, ...destination(at, c * 120, 300) });
    }
    const t0 = performance.now();
    const towers = groupMeasuredCells(cells, 'opencellid');
    expect(towers.length).toBeGreaterThan(15_000);
    expect(performance.now() - t0).toBeLessThan(5000);
  });
});
