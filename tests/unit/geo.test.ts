import { describe, expect, it } from 'vitest';
import {
  angleDiff,
  bboxAreaM2,
  bboxAround,
  bearingDeg,
  cardinal,
  destination,
  distanceM,
  formatBearing,
  formatDistance,
  parseCoordinates,
  sectorPolygon,
  tileBBox,
} from '../../src/lib/geo';

const NYC = { lat: 40.7128, lon: -74.006 };
const LONDON = { lat: 51.5074, lon: -0.1278 };

describe('distance and bearing', () => {
  it('computes NYC→London distance within 0.5%', () => {
    expect(distanceM(NYC, LONDON) / 1000).toBeCloseTo(5570, -1);
  });

  it('computes cardinal bearings', () => {
    const o = { lat: 0, lon: 0 };
    expect(bearingDeg(o, { lat: 1, lon: 0 })).toBeCloseTo(0, 6);
    expect(bearingDeg(o, { lat: 0, lon: 1 })).toBeCloseTo(90, 6);
    expect(bearingDeg(o, { lat: -1, lon: 0 })).toBeCloseTo(180, 6);
    expect(bearingDeg(o, { lat: 0, lon: -1 })).toBeCloseTo(270, 6);
  });

  it('NYC→London initial bearing is about 51°', () => {
    expect(bearingDeg(NYC, LONDON)).toBeCloseTo(51.2, 0);
  });

  it('destination round-trips with distance and bearing', () => {
    for (const brg of [0, 37, 90, 181, 270, 359]) {
      const p = destination(NYC, brg, 2500);
      expect(distanceM(NYC, p)).toBeCloseTo(2500, 3);
      expect(Math.abs(angleDiff(bearingDeg(NYC, p), brg))).toBeLessThan(0.01);
    }
  });

  it('angleDiff wraps correctly', () => {
    expect(angleDiff(350, 10)).toBe(20);
    expect(angleDiff(10, 350)).toBe(-20);
    expect(angleDiff(0, 180)).toBe(180);
    expect(angleDiff(90, 90)).toBe(0);
  });
});

describe('sector polygon', () => {
  it('starts and ends at the centre and spans the beam', () => {
    const ring = sectorPolygon(NYC, 120, 60, 1000);
    expect(ring[0]).toEqual([NYC.lat, NYC.lon]);
    expect(ring[ring.length - 1]).toEqual([NYC.lat, NYC.lon]);
    const arc = ring.slice(1, -1).map(([lat, lon]) => ({ lat, lon }));
    for (const p of arc) expect(distanceM(NYC, p)).toBeCloseTo(1000, 3);
    expect(bearingDeg(NYC, arc[0])).toBeCloseTo(90, 3);
    expect(bearingDeg(NYC, arc[arc.length - 1])).toBeCloseTo(150, 3);
  });
});

describe('bounding boxes', () => {
  it('bboxAround covers the radius', () => {
    const b = bboxAround(NYC, 1000);
    expect(distanceM(NYC, { lat: b.north, lon: NYC.lon })).toBeCloseTo(1000, 0);
    expect(distanceM(NYC, { lat: NYC.lat, lon: b.east })).toBeCloseTo(1000, -1);
  });

  it('tiles stay under the OpenCelliD 4 km² limit', () => {
    const b = bboxAround(NYC, 3000);
    const tiles = tileBBox(b, 3_900_000);
    expect(tiles.length).toBe(16);
    for (const t of tiles) expect(bboxAreaM2(t)).toBeLessThan(4_000_000);
    const total = tiles.reduce((s, t) => s + bboxAreaM2(t), 0);
    expect(total).toBeCloseTo(bboxAreaM2(b), -3);
  });
});

describe('parseCoordinates', () => {
  const cases: [string, number, number][] = [
    ['40.7128, -74.0060', 40.7128, -74.006],
    ['40.7128,-74.0060', 40.7128, -74.006],
    ['40.7128 -74.0060', 40.7128, -74.006],
    [`40°42'46"N 74°0'22"W`, 40.71278, -74.00611],
    [`40° 42' 46.08" N, 74° 0' 21.6" W`, 40.7128, -74.006],
    ['N40.7128 W74.0060', 40.7128, -74.006],
    ['40.7128N 74.0060W', 40.7128, -74.006],
    ['33.8688 S, 151.2093 E', -33.8688, 151.2093],
    ['geo:51.5074,-0.1278', 51.5074, -0.1278],
    ['https://www.google.com/maps/@48.8584,2.2945,17z', 48.8584, 2.2945],
    ['40d42m46s N, 74d0m22s W', 40.71278, -74.00611],
  ];
  for (const [input, lat, lon] of cases) {
    it(`parses ${input}`, () => {
      const p = parseCoordinates(input);
      expect(p).not.toBeNull();
      expect(p!.lat).toBeCloseTo(lat, 4);
      expect(p!.lon).toBeCloseTo(lon, 4);
    });
  }
  for (const bad of ['Times Square', '1600 Amphitheatre Parkway', '95, 10', '10, 200', '', '12']) {
    it(`rejects "${bad}"`, () => {
      expect(parseCoordinates(bad)).toBeNull();
    });
  }
});

describe('formatting', () => {
  it('formats distances', () => {
    expect(formatDistance(450)).toBe('450 m');
    expect(formatDistance(1234)).toBe('1.23 km');
    expect(formatDistance(23456)).toBe('23.5 km');
  });
  it('formats bearings without rounding to 360', () => {
    expect(formatBearing(359.7)).toBe('000° N');
    expect(formatBearing(237)).toBe('237° WSW');
    expect(formatBearing(225)).toBe('225° SW');
    expect(cardinal(90)).toBe('E');
  });
});
