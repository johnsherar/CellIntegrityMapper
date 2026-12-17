/**
 * Point-to-point link analysis between the receive antenna and a tower: line of sight
 * over the terrain profile, first-Fresnel-zone clearance (with Earth curvature, k = 4/3),
 * terrain diffraction loss, and the elevation angle to aim the antenna at.
 */
import { earthBulgeM, elevationAngleDeg, fresnelRadiusM, K_FACTOR } from './propagation';

const EARTH_RADIUS_KM = 6371.0088;

export interface ProfilePoint {
  distM: number;
  elevM: number;
}

export interface LinkPoint {
  distM: number;
  /** Terrain height + Earth bulge, metres ASL. */
  terrainM: number;
  /** Raw terrain height, metres ASL. */
  groundM: number;
  /** Height of the straight line between the antennas, metres ASL. */
  losM: number;
  fresnelM: number;
  /** Clearance of the line of sight above terrain, metres (negative = blocked). */
  clearanceM: number;
}

export type LinkStatus = 'clear' | 'fresnel' | 'blocked';

export interface LinkAnalysis {
  points: LinkPoint[];
  distanceM: number;
  rxAslM: number;
  txAslM: number;
  /** Aim angle from the receive antenna, degrees above horizontal. */
  elevationDeg: number;
  status: LinkStatus;
  /** Worst clearance as a fraction of the local first Fresnel radius (≥ 0.6 is good). */
  worstFresnelRatio: number;
  /** Where the worst obstruction is. */
  worstAtM: number;
  worstClearanceM: number;
  /** Extra path loss caused by terrain (Bullington diffraction), dB; 0 when the path is clear. */
  diffractionLossDb: number;
}

/**
 * Loss of a single knife edge, J(ν), in dB, for the Fresnel–Kirchhoff diffraction
 * parameter ν (ITU-R P.526 eq. 31). ν < 0 means the edge is below the line of sight.
 */
export function knifeEdgeLossDb(nu: number): number {
  if (nu <= -0.78) return 0;
  return 6.9 + 20 * Math.log10(Math.sqrt((nu - 0.1) ** 2 + 1) + nu - 0.1);
}

/**
 * Terrain diffraction loss (dB) over a profile by the Bullington method, as specified
 * in ITU-R P.1812 §4.3.1 (from P.526): the terrain is replaced by one equivalent knife
 * edge where the horizon rays from both ends meet, plus the empirical correction for
 * several obstacles. Earth curvature uses the effective radius k × 6371 km.
 *
 * `profile` runs from end A to end B; heights are metres above ground at each end.
 */
export function bullingtonLossDb(
  profile: ProfilePoint[],
  aHeightM: number,
  bHeightM: number,
  freqMHz: number,
  k = K_FACTOR,
): number {
  const n = profile.length;
  const d = profile[n - 1]?.distM / 1000; // km
  if (n < 3 || !(d > 0)) return 0;
  const hts = profile[0].elevM + aHeightM;
  const hrs = profile[n - 1].elevM + bHeightM;
  const ce = 1 / (k * EARTH_RADIUS_KM); // effective Earth curvature, 1/km
  const lambda = 299.792458 / freqMHz; // m
  // Height of intermediate point i with Earth bulge, m.
  const h = (i: number) => {
    const di = profile[i].distM / 1000;
    return profile[i].elevM + 500 * ce * di * (d - di);
  };

  // Highest slope from end A to any intermediate point (m/km).
  let stim = -Infinity;
  for (let i = 1; i < n - 1; i++) {
    const di = profile[i].distM / 1000;
    if (di <= 0 || di >= d) continue;
    stim = Math.max(stim, (h(i) - hts) / di);
  }
  if (stim === -Infinity) return 0;
  const str = (hrs - hts) / d; // slope of the direct line A→B

  let luc: number;
  if (stim < str) {
    // Line of sight: the point with the highest diffraction parameter.
    let numax = -Infinity;
    for (let i = 1; i < n - 1; i++) {
      const di = profile[i].distM / 1000;
      if (di <= 0 || di >= d) continue;
      const nu = (h(i) - (hts * (d - di) + hrs * di) / d) * Math.sqrt((0.002 * d) / (lambda * di * (d - di)));
      numax = Math.max(numax, nu);
    }
    luc = knifeEdgeLossDb(numax);
  } else {
    // Beyond the horizon: one equivalent edge where the two horizon rays cross.
    let srim = -Infinity;
    for (let i = 1; i < n - 1; i++) {
      const di = profile[i].distM / 1000;
      if (di <= 0 || di >= d) continue;
      srim = Math.max(srim, (h(i) - hrs) / (d - di));
    }
    const dbp = Math.min(d * 0.999, Math.max(d * 0.001, (hrs - hts + srim * d) / (stim + srim)));
    const nub = (hts + stim * dbp - (hts * (d - dbp) + hrs * dbp) / d) * Math.sqrt((0.002 * d) / (lambda * dbp * (d - dbp)));
    luc = knifeEdgeLossDb(nub);
  }
  return luc + (1 - Math.exp(-luc / 6)) * (10 + 0.02 * d);
}

export interface LinkSummary {
  status: LinkStatus;
  diffractionLossDb: number;
}

/** Line-of-sight status and terrain loss only, without building the full point list. */
export function linkSummary(profile: ProfilePoint[], rxHeightM: number, txHeightM: number, freqMHz: number): LinkSummary {
  const n = profile.length;
  if (n < 2) return { status: 'clear', diffractionLossDb: 0 };
  const D = profile[n - 1].distM;
  const rxAsl = profile[0].elevM + rxHeightM;
  const txAsl = profile[n - 1].elevM + txHeightM;
  let worstRatio = Infinity;
  let blocked = false;
  for (let i = 1; i < n - 1; i++) {
    const d1 = profile[i].distM;
    const d2 = Math.max(0, D - d1);
    const clearance = rxAsl + ((txAsl - rxAsl) * d1) / (D || 1) - (profile[i].elevM + earthBulgeM(d1, d2));
    if (clearance < 0) blocked = true;
    const fz = fresnelRadiusM(d1, d2, freqMHz);
    if (fz > 0) worstRatio = Math.min(worstRatio, clearance / fz);
  }
  return {
    status: blocked ? 'blocked' : worstRatio < 0.6 ? 'fresnel' : 'clear',
    diffractionLossDb: bullingtonLossDb(profile, rxHeightM, txHeightM, freqMHz),
  };
}

export function analyzeLink(
  profile: ProfilePoint[],
  rxHeightM: number,
  txHeightM: number,
  freqMHz: number,
): LinkAnalysis {
  if (profile.length < 2) throw new Error('Profile needs at least two points');
  const D = profile[profile.length - 1].distM;
  const rxAsl = profile[0].elevM + rxHeightM;
  const txAsl = profile[profile.length - 1].elevM + txHeightM;
  let worstRatio = Infinity;
  let worstAt = 0;
  let worstClear = Infinity;
  let blocked = false;
  const points = profile.map((p, i) => {
    const d1 = p.distM;
    const d2 = Math.max(0, D - d1);
    const bulge = earthBulgeM(d1, d2);
    const terrain = p.elevM + bulge;
    const los = rxAsl + ((txAsl - rxAsl) * d1) / (D || 1);
    const fz = fresnelRadiusM(d1, d2, freqMHz);
    const clearance = los - terrain;
    // Ignore the endpoints themselves (antennas sit on them).
    if (i > 0 && i < profile.length - 1) {
      if (clearance < 0) blocked = true;
      const ratio = fz > 0 ? clearance / fz : Infinity;
      if (ratio < worstRatio) {
        worstRatio = ratio;
        worstAt = d1;
        worstClear = clearance;
      }
    }
    return { distM: d1, terrainM: terrain, groundM: p.elevM, losM: los, fresnelM: fz, clearanceM: clearance };
  });
  const status: LinkStatus = blocked ? 'blocked' : worstRatio < 0.6 ? 'fresnel' : 'clear';
  return {
    points,
    distanceM: D,
    rxAslM: rxAsl,
    txAslM: txAsl,
    elevationDeg: elevationAngleDeg(rxAsl, txAsl, D),
    status,
    worstFresnelRatio: Number.isFinite(worstRatio) ? worstRatio : 1,
    worstAtM: worstAt,
    worstClearanceM: Number.isFinite(worstClear) ? worstClear : 0,
    diffractionLossDb: bullingtonLossDb(profile, rxHeightM, txHeightM, freqMHz),
  };
}

/** Short form for lists and badges. */
export const LINK_STATUS_SHORT: Record<LinkStatus, string> = {
  clear: 'clear line of sight',
  fresnel: 'line of sight partly obstructed',
  blocked: 'terrain in the way',
};

export const LINK_STATUS_TEXT: Record<LinkStatus, string> = {
  clear: 'Clear line of sight',
  fresnel: 'Line of sight, Fresnel zone partly blocked',
  blocked: 'Terrain blocks line of sight',
};
