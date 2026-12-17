/**
 * Point-to-point link analysis between the receive antenna and a tower: line of sight
 * over the terrain profile, first-Fresnel-zone clearance (with Earth curvature, k = 4/3)
 * and the elevation angle to aim the antenna at.
 */
import { earthBulgeM, elevationAngleDeg, fresnelRadiusM } from './propagation';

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
  };
}

export const LINK_STATUS_TEXT: Record<LinkStatus, string> = {
  clear: 'Clear line of sight',
  fresnel: 'Line of sight, Fresnel zone partly blocked',
  blocked: 'Terrain blocks line of sight',
};
