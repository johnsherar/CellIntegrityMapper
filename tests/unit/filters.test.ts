import { describe, expect, it } from 'vitest';
import type { Cell, Tower } from '../../src/types';
import { applyFilters, computeFacets, DEFAULT_FILTERS, toggle } from '../../src/lib/filters';

function cell(id: string, p: Partial<Cell>): Cell {
  return { id, towerId: 't', tech: 'LTE', mcc: 1, mnc: 1, carrier: 'A', carrierKey: 'a', rangeM: 1000, ...p };
}

const towers: Tower[] = [
  {
    id: 't1',
    source: 'demo',
    lat: 0,
    lon: 0,
    positionEstimated: false,
    cells: [
      cell('1', { tech: 'LTE', band: 'B12', freqMHz: 739, bandwidthMHz: 10 }),
      cell('2', { tech: 'NR', band: 'n71', freqMHz: 630, bandwidthMHz: 20, carrier: 'B', carrierKey: 'b' }),
      cell('3', { tech: 'UMTS' }),
    ],
  },
  {
    id: 't2',
    source: 'demo',
    lat: 0.1,
    lon: 0,
    positionEstimated: false,
    cells: [cell('4', { tech: 'NR', band: 'n41', freqMHz: 2500, bandwidthMHz: 100 })],
  },
];

describe('applyFilters', () => {
  it('passes everything by default', () => {
    expect(applyFilters(towers, DEFAULT_FILTERS)).toEqual(towers);
  });
  it('filters by technology and drops empty towers', () => {
    const r = applyFilters(towers, { ...DEFAULT_FILTERS, generations: ['3G'] });
    expect(r).toHaveLength(1);
    expect(r[0].cells.map((c) => c.id)).toEqual(['3']);
  });
  it('filters by carrier, band and bandwidth (unknown is its own bucket)', () => {
    expect(applyFilters(towers, { ...DEFAULT_FILTERS, excludedCarriers: ['a'] }).flatMap((t) => t.cells.map((c) => c.id))).toEqual(['2']);
    expect(applyFilters(towers, { ...DEFAULT_FILTERS, excludedBands: ['?', 'B12'] }).flatMap((t) => t.cells.map((c) => c.id))).toEqual(['2', '4']);
    expect(applyFilters(towers, { ...DEFAULT_FILTERS, excludedBandwidths: ['10', '20', '?'] }).flatMap((t) => t.cells.map((c) => c.id))).toEqual(['4']);
  });
  it('limits by distance from the origin', () => {
    const r = applyFilters(towers, { ...DEFAULT_FILTERS, maxDistanceKm: 5 }, { lat: 0, lon: 0 });
    expect(r.map((t) => t.id)).toEqual(['t1']);
  });
});

describe('computeFacets', () => {
  it('counts options across loaded cells', () => {
    const f = computeFacets(towers);
    expect(f.totalCells).toBe(4);
    expect(f.generations.find((g) => g.key === '5G')?.count).toBe(2);
    expect(f.carriers[0]).toMatchObject({ key: 'a', count: 3 });
    expect(f.bands.map((b) => b.key)).toEqual(['B12', 'n41', 'n71', '?']);
    expect(f.bandwidths.map((b) => b.key)).toEqual(['10', '20', '100', '?']);
  });
  it('toggle adds and removes', () => {
    expect(toggle(['a'], 'b')).toEqual(['a', 'b']);
    expect(toggle(['a', 'b'], 'a')).toEqual(['b']);
  });
});
