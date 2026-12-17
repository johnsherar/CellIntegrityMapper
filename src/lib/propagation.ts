/**
 * A deliberately simple radio model used to draw estimated coverage and to rank towers.
 * It is a log-distance path-loss model with a 3GPP-style sector antenna pattern. Terrain
 * is not part of it: callers that have a terrain profile pass the diffraction loss in as
 * `extraLossDb` (see link.ts). Its output is a rough guide, not a prediction.
 */
import type { Cell, Environment, LatLon, Tech } from '../types';
import { angleDiff, bearingDeg, distanceM } from './geo';

/** Path-loss exponent per environment. */
export const PATH_LOSS_EXPONENT: Record<Environment, number> = {
  urban: 3.5,
  suburban: 3.0,
  rural: 2.6,
};

/** Free-space path loss at 1 m for frequency f (MHz), dB. */
export function fsplAt1m(freqMHz: number): number {
  return 20 * Math.log10(freqMHz) - 27.55;
}

/** Extra loss for frequencies that suffer from foliage, body and building loss. */
export function excessLossDb(freqMHz: number): number {
  if (freqMHz >= 24_000) return 20;
  if (freqMHz >= 3_000) return 3;
  return 0;
}

export function pathLossDb(distM: number, freqMHz: number, env: Environment): number {
  const n = PATH_LOSS_EXPONENT[env];
  return fsplAt1m(freqMHz) + 10 * n * Math.log10(Math.max(1, distM)) + excessLossDb(freqMHz);
}

/**
 * Horizontal sector pattern attenuation (3GPP TR 36.814): −min(12 (φ/φ3dB)², Am), dB.
 * `offAxisDeg` is the angle from boresight.
 */
export function sectorGainDb(offAxisDeg: number, beamwidthDeg: number, frontToBackDb = 25): number {
  const r = offAxisDeg / beamwidthDeg;
  return -Math.min(12 * r * r, frontToBackDb);
}

/** Which measurement a technology reports, and its quality thresholds in dBm. */
export const METRIC: Record<Tech, { name: string; excellent: number; floor: number }> = {
  LTE: { name: 'RSRP', excellent: -80, floor: -120 },
  NR: { name: 'SS-RSRP', excellent: -80, floor: -120 },
  UMTS: { name: 'RSCP', excellent: -70, floor: -115 },
  CDMA: { name: 'RSSI', excellent: -70, floor: -110 },
  GSM: { name: 'RSSI', excellent: -65, floor: -110 },
};

/**
 * Assumed reference-signal EIRP per technology (dBm): transmit power per reference
 * resource + antenna gain − feeder loss. Mid-band NR gets a beamforming bonus.
 */
export function referenceEirpDbm(tech: Tech, freqMHz: number): number {
  switch (tech) {
    case 'LTE':
      return 30;
    case 'NR':
      if (freqMHz >= 24_000) return 45;
      if (freqMHz >= 2_400) return 35;
      return 30;
    case 'UMTS':
      return 48;
    case 'CDMA':
      return 50;
    case 'GSM':
      return 58;
  }
}

/** Antenna height assumed when a tower's height is unknown, metres above ground. */
export const DEFAULT_TOWER_HEIGHT_M = 30;

/** Default carrier frequency when a cell's band is unknown. */
export function defaultFreqMHz(tech: Tech): number {
  switch (tech) {
    case 'GSM':
      return 900;
    case 'CDMA':
      return 850;
    case 'UMTS':
      return 2100;
    case 'LTE':
      return 1900;
    case 'NR':
      return 2500;
  }
}

/** Distance (m) at which the boresight signal falls to the "poor" edge for a cell. */
export function estimateRangeM(tech: Tech, freqMHz: number | undefined, env: Environment = 'suburban'): number {
  const f = freqMHz ?? defaultFreqMHz(tech);
  const edge = METRIC[tech].floor + 5;
  const budget = referenceEirpDbm(tech, f) - edge - fsplAt1m(f) - excessLossDb(f);
  const d = 10 ** (budget / (10 * PATH_LOSS_EXPONENT[env]));
  return Math.round(Math.min(35_000, Math.max(150, d)));
}

export interface SignalEstimate {
  dbm: number;
  metric: string;
  /** 0 (no service) … 1 (excellent). */
  quality: number;
  /** 0–4 bars. */
  bars: number;
  distanceM: number;
  /** Angle between the sector boresight and the direction to the receiver (deg), if directional. */
  offAxisDeg?: number;
  /** True when the receiver lies within the half-power beamwidth (or the cell is omni). */
  inMainLobe: boolean;
}

export function qualityFromDbm(tech: Tech, dbm: number): number {
  const { excellent, floor } = METRIC[tech];
  return Math.min(1, Math.max(0, (dbm - floor) / (excellent - floor)));
}

export function barsFromQuality(q: number): number {
  if (q <= 0) return 0;
  return Math.min(4, Math.max(1, Math.ceil(q * 4)));
}

/**
 * Estimated downlink signal from `cell` (on a tower at `tower`) at `rx`.
 * `rxGainDbi` is the receiving antenna's gain when pointed at the tower; `extraLossDb`
 * is any additional path loss, such as terrain diffraction.
 */
export function estimateSignal(
  cell: Cell,
  tower: LatLon,
  rx: LatLon,
  env: Environment,
  rxGainDbi = 0,
  extraLossDb = 0,
): SignalEstimate {
  const f = cell.freqMHz ?? defaultFreqMHz(cell.tech);
  const d = distanceM(tower, rx);
  let patternDb = 0;
  let offAxis: number | undefined;
  let inMainLobe = true;
  if (typeof cell.azimuth === 'number') {
    const bw = cell.beamwidth ?? 65;
    offAxis = Math.abs(angleDiff(cell.azimuth, bearingDeg(tower, rx)));
    patternDb = sectorGainDb(offAxis, bw);
    inMainLobe = offAxis <= bw / 2;
  }
  const dbm = referenceEirpDbm(cell.tech, f) + patternDb + rxGainDbi - pathLossDb(d, f, env) - extraLossDb;
  const quality = qualityFromDbm(cell.tech, dbm);
  return {
    dbm,
    metric: METRIC[cell.tech].name,
    quality,
    bars: barsFromQuality(quality),
    distanceM: d,
    offAxisDeg: offAxis,
    inMainLobe,
  };
}

/** First Fresnel-zone radius (m) at a point d1/d2 metres from either end, for f MHz. */
export function fresnelRadiusM(d1M: number, d2M: number, freqMHz: number): number {
  const total = d1M + d2M;
  if (total <= 0) return 0;
  const lambda = 299.792458 / freqMHz; // metres
  return Math.sqrt((lambda * d1M * d2M) / total);
}

/** Effective Earth radius factor for standard atmospheric refraction. */
export const K_FACTOR = 4 / 3;

/** Earth bulge (m) at a point d1/d2 metres from the path ends. */
export function earthBulgeM(d1M: number, d2M: number, k = K_FACTOR): number {
  return (d1M * d2M) / (2 * k * 6_371_008.8);
}

/**
 * Elevation angle (degrees, positive = up) from an antenna at `fromAslM` to one at
 * `toAslM`, `distM` apart, accounting for Earth curvature with refraction.
 */
export function elevationAngleDeg(fromAslM: number, toAslM: number, distM: number, k = K_FACTOR): number {
  if (distM <= 0) return 0;
  const drop = (distM * distM) / (2 * k * 6_371_008.8);
  return (Math.atan2(toAslM - fromAslM - drop, distM) * 180) / Math.PI;
}
