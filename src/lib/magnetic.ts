import geomagnetism from 'geomagnetism';
import type { LatLon } from '../types';
import { norm360 } from './geo';

/**
 * Magnetic declination (degrees, east positive) at a location and date, from the
 * World Magnetic Model (WMM2025, bundled in the `geomagnetism` package).
 */
export function declinationDeg(p: LatLon, date = new Date()): number {
  try {
    const model = geomagnetism.model(date, { allowOutOfBoundsModel: true });
    const d = model.point([p.lat, p.lon]).decl;
    return Number.isFinite(d) ? d : 0;
  } catch {
    return 0;
  }
}

/** Converts a true bearing to the reading a magnetic compass would show. */
export function trueToMagnetic(trueDeg: number, declination: number): number {
  return norm360(trueDeg - declination);
}

export function magneticToTrue(magDeg: number, declination: number): number {
  return norm360(magDeg + declination);
}

export function formatDeclination(d: number): string {
  return `${Math.abs(d).toFixed(1)}° ${d >= 0 ? 'E' : 'W'}`;
}
