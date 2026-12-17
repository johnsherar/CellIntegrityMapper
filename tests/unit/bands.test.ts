import { describe, expect, it } from 'vitest';
import {
  bandSortKey,
  earfcnInfo,
  formatFreq,
  freqClass,
  gsmArfcnInfo,
  nrarfcnInfo,
  nrarfcnToFreq,
  resolveBand,
  uarfcnInfo,
} from '../../src/lib/bands';

describe('EARFCN', () => {
  it.each([
    [5110, 12, 739],
    [5230, 13, 751],
    [66786, 66, 2145],
    [68661, 71, 624.5],
    [850, 2, 1955],
    [2175, 4, 2132.5],
    [40072, 41, 2538.2],
    [1300, 3, 1815],
    [6300, 20, 806],
  ])('EARFCN %i → B%i @ %f MHz', (earfcn, band, f) => {
    expect(earfcnInfo(earfcn)).toEqual({ band, freqMHz: f });
  });
  it('returns null outside known bands', () => {
    expect(earfcnInfo(99999)).toBeNull();
  });
});

describe('NR-ARFCN', () => {
  it('uses the global raster', () => {
    expect(nrarfcnToFreq(126400)).toBeCloseTo(632, 6);
    expect(nrarfcnToFreq(520110)).toBeCloseTo(2600.55, 6);
    expect(nrarfcnToFreq(653952)).toBeCloseTo(3809.28, 6);
    expect(nrarfcnToFreq(2079167)).toBeCloseTo(28000.08, 4);
  });
  it('resolves overlapping bands by region', () => {
    expect(nrarfcnInfo(126400, 310)?.band).toBe(71);
    expect(nrarfcnInfo(520110, 310)?.band).toBe(41);
    expect(nrarfcnInfo(640000, 310)?.band).toBe(77); // 3600 MHz in the US → n77
    expect(nrarfcnInfo(640000, 262)?.band).toBe(78); // 3600 MHz in Germany → n78
  });
});

describe('UARFCN and GSM ARFCN', () => {
  it('maps UMTS channels', () => {
    expect(uarfcnInfo(10700)).toEqual({ band: 1, freqMHz: 2140 });
    expect(uarfcnInfo(4385)).toEqual({ band: 5, freqMHz: 877 });
    expect(uarfcnInfo(9800)).toEqual({ band: 2, freqMHz: 1960 });
    expect(uarfcnInfo(2950)).toEqual({ band: 8, freqMHz: 930 });
  });
  it('maps GSM channels, resolving PCS/DCS by region', () => {
    expect(gsmArfcnInfo(190)).toEqual({ band: '850', freqMHz: 881.6 });
    expect(gsmArfcnInfo(62)).toEqual({ band: '900', freqMHz: 947.4 });
    expect(gsmArfcnInfo(600, 310)?.band).toBe('1900');
    expect(gsmArfcnInfo(600, 234)?.band).toBe('1800');
  });
});

describe('resolveBand', () => {
  it('normalises explicit labels', () => {
    expect(resolveBand('LTE', { band: '12' })).toEqual({ band: 'B12', freqMHz: 737.45 });
    expect(resolveBand('LTE', { band: 'B66' }).band).toBe('B66');
    expect(resolveBand('NR', { band: 'n71' }).band).toBe('n71');
    expect(resolveBand('NR', { band: '77' }).band).toBe('n77');
    expect(resolveBand('UMTS', { band: 2 }).band).toBe('UMTS B2');
    expect(resolveBand('GSM', { band: '1900' })).toEqual({ band: 'GSM 1900', freqMHz: 1900 });
  });
  it('derives the band from an ARFCN or a frequency', () => {
    expect(resolveBand('LTE', { arfcn: 5110 })).toEqual({ band: 'B12', freqMHz: 739 });
    expect(resolveBand('NR', { freqMHz: 3700, mcc: 310 }).band).toBe('n77');
    expect(resolveBand('LTE', {})).toEqual({});
  });
});

describe('frequency helpers', () => {
  it('classifies frequencies', () => {
    expect(freqClass(700)).toBe('low');
    expect(freqClass(1900)).toBe('mid');
    expect(freqClass(3700)).toBe('upper');
    expect(freqClass(28000)).toBe('mmwave');
    expect(freqClass(undefined)).toBeUndefined();
  });
  it('formats frequencies', () => {
    expect(formatFreq(739)).toBe('739 MHz');
    expect(formatFreq(1900)).toBe('1.9 GHz');
    expect(formatFreq(2145)).toBe('2.15 GHz');
    expect(formatFreq(28000)).toBe('28 GHz');
  });
  it('sorts band labels naturally', () => {
    const bands = ['n71', 'B12', 'B2', 'GSM 850', 'UMTS B5', 'n41', 'B66'];
    expect([...bands].sort((a, b) => bandSortKey(a) - bandSortKey(b))).toEqual([
      'GSM 850',
      'UMTS B5',
      'B2',
      'B12',
      'B66',
      'n41',
      'n71',
    ]);
  });
});
