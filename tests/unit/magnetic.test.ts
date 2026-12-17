import { describe, expect, it } from 'vitest';
import { declinationDeg, formatDeclination, trueToMagnetic } from '../../src/lib/magnetic';

describe('magnetic declination (WMM2025)', () => {
  const date = new Date('2026-06-01T00:00:00Z');
  it('is westerly in New York and easterly in Seattle', () => {
    const nyc = declinationDeg({ lat: 40.7128, lon: -74.006 }, date);
    const sea = declinationDeg({ lat: 47.6062, lon: -122.3321 }, date);
    expect(nyc).toBeLessThan(-11);
    expect(nyc).toBeGreaterThan(-14);
    expect(sea).toBeGreaterThan(14);
    expect(sea).toBeLessThan(16.5);
  });
  it('converts true to magnetic bearings', () => {
    expect(trueToMagnetic(100, -12)).toBe(112);
    expect(trueToMagnetic(5, 15)).toBe(350);
    expect(formatDeclination(-12.46)).toBe('12.5° W');
  });
});
