import type { LatLon } from '../types';

/** Mean Earth radius (IUGG), metres. */
export const EARTH_RADIUS_M = 6_371_008.8;

const toRad = (d: number) => (d * Math.PI) / 180;
const toDeg = (r: number) => (r * 180) / Math.PI;

/** Normalise an angle to [0, 360). */
export function norm360(deg: number): number {
  const r = deg % 360;
  return r < 0 ? r + 360 : r;
}

/** Signed smallest difference `to - from`, in (-180, 180]. Positive = clockwise. */
export function angleDiff(from: number, to: number): number {
  let d = norm360(to - from);
  if (d > 180) d -= 360;
  return d;
}

/** Great-circle distance in metres (haversine). */
export function distanceM(a: LatLon, b: LatLon): number {
  const φ1 = toRad(a.lat);
  const φ2 = toRad(b.lat);
  const dφ = φ2 - φ1;
  const dλ = toRad(b.lon - a.lon);
  const h = Math.sin(dφ / 2) ** 2 + Math.cos(φ1) * Math.cos(φ2) * Math.sin(dλ / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Initial great-circle bearing from `a` to `b`, degrees true in [0, 360). */
export function bearingDeg(a: LatLon, b: LatLon): number {
  const φ1 = toRad(a.lat);
  const φ2 = toRad(b.lat);
  const dλ = toRad(b.lon - a.lon);
  const y = Math.sin(dλ) * Math.cos(φ2);
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(dλ);
  return norm360(toDeg(Math.atan2(y, x)));
}

/** Point reached by travelling `distM` metres from `p` on initial bearing `brngDeg`. */
export function destination(p: LatLon, brngDeg: number, distM: number): LatLon {
  const δ = distM / EARTH_RADIUS_M;
  const θ = toRad(brngDeg);
  const φ1 = toRad(p.lat);
  const λ1 = toRad(p.lon);
  const sinφ2 = Math.sin(φ1) * Math.cos(δ) + Math.cos(φ1) * Math.sin(δ) * Math.cos(θ);
  const φ2 = Math.asin(sinφ2);
  const λ2 =
    λ1 + Math.atan2(Math.sin(θ) * Math.sin(δ) * Math.cos(φ1), Math.cos(δ) - Math.sin(φ1) * sinφ2);
  return { lat: toDeg(φ2), lon: ((toDeg(λ2) + 540) % 360) - 180 };
}

/** Linear interpolation along the great circle from `a` to `b`, `t` in [0, 1]. */
export function interpolate(a: LatLon, b: LatLon, t: number): LatLon {
  const d = distanceM(a, b);
  if (d < 1e-6) return { ...a };
  return destination(a, bearingDeg(a, b), d * t);
}

/**
 * Polygon (closed ring of [lat, lon]) approximating an antenna sector: the wedge from
 * `center` between `azimuth ± beamwidth/2` out to `radiusM`.
 */
export function sectorPolygon(
  center: LatLon,
  azimuth: number,
  beamwidth: number,
  radiusM: number,
  stepDeg = 4,
): [number, number][] {
  const start = azimuth - beamwidth / 2;
  const steps = Math.max(2, Math.ceil(beamwidth / stepDeg));
  const ring: [number, number][] = [[center.lat, center.lon]];
  for (let i = 0; i <= steps; i++) {
    const p = destination(center, start + (beamwidth * i) / steps, radiusM);
    ring.push([p.lat, p.lon]);
  }
  ring.push([center.lat, center.lon]);
  return ring;
}

export interface BBox {
  south: number;
  west: number;
  north: number;
  east: number;
}

/** Bounding box containing the circle of `radiusM` around `c`. */
export function bboxAround(c: LatLon, radiusM: number): BBox {
  const dLat = toDeg(radiusM / EARTH_RADIUS_M);
  const cosφ = Math.max(0.01, Math.cos(toRad(c.lat)));
  const dLon = toDeg(radiusM / (EARTH_RADIUS_M * cosφ));
  return { south: c.lat - dLat, north: c.lat + dLat, west: c.lon - dLon, east: c.lon + dLon };
}

/** Approximate area of a lat/lon box in square metres. */
export function bboxAreaM2(b: BBox): number {
  const h = toRad(b.north - b.south) * EARTH_RADIUS_M;
  const midφ = toRad((b.north + b.south) / 2);
  const w = toRad(b.east - b.west) * EARTH_RADIUS_M * Math.cos(midφ);
  return Math.abs(h * w);
}

/** Splits a box into a grid of tiles each no larger than `maxAreaM2`. */
export function tileBBox(b: BBox, maxAreaM2: number): BBox[] {
  const area = bboxAreaM2(b);
  const n = Math.max(1, Math.ceil(Math.sqrt(area / maxAreaM2)));
  const tiles: BBox[] = [];
  const dLat = (b.north - b.south) / n;
  const dLon = (b.east - b.west) / n;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      tiles.push({
        south: b.south + i * dLat,
        north: b.south + (i + 1) * dLat,
        west: b.west + j * dLon,
        east: b.west + (j + 1) * dLon,
      });
    }
  }
  return tiles;
}

// ---------------------------------------------------------------------------
// Coordinate parsing & formatting
// ---------------------------------------------------------------------------

/** Parses one coordinate component: decimal or degrees/minutes/seconds with hemisphere. */
function parseComponent(raw: string): { value: number; hemi?: string } | null {
  let s = raw.trim();
  if (!s) return null;
  let hemi: string | undefined;
  const lead = s.match(/^([NSEWnsew])\s*/);
  const trail = s.match(/\s*([NSEWnsew])$/);
  // A trailing lowercase "s" after a minutes mark is a seconds unit, not "south".
  const secondsUnit = trail && trail[1] === 's' && /\d\s*(m|'|′|’)/.test(s);
  if (lead) {
    hemi = lead[1].toUpperCase();
    s = s.slice(lead[0].length);
  } else if (trail && !secondsUnit) {
    hemi = trail[1].toUpperCase();
    s = s.slice(0, s.length - trail[0].length);
  }
  // Numbers separated by degree/minute/second marks or whitespace.
  const nums = s
    .replace(/[°º˚]|d(?=\s|\d|$)/gi, ' ')
    .replace(/['′’]|m(?=\s|\d|$)/gi, ' ')
    .replace(/["″”]|''|s(?=\s|$)/gi, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map(Number);
  if (nums.length === 0 || nums.length > 3 || nums.some((n) => !Number.isFinite(n))) return null;
  const [d, m = 0, sec = 0] = nums;
  if (nums.length > 1 && (m < 0 || m >= 60 || sec < 0 || sec >= 60)) return null;
  const sign = d < 0 || Object.is(d, -0) ? -1 : 1;
  let value = sign * (Math.abs(d) + m / 60 + sec / 3600);
  if (hemi === 'S' || hemi === 'W') value = -Math.abs(value);
  return { value, hemi };
}

/**
 * Parses free-form coordinates such as
 * `40.7128, -74.0060`, `40.7128 -74.006`, `40°42'46"N 74°0'22"W`, `N40.7 W74.0`, or
 * `geo:40.7,-74.0`. Returns null when the text is not a coordinate pair.
 */
export function parseCoordinates(input: string): LatLon | null {
  let s = input.trim();
  if (!s) return null;
  s = s.replace(/^geo:/i, '').replace(/[;?].*$/, '');
  // Google Maps style URLs: ...@lat,lon,zoom or ?q=lat,lon
  const url = s.match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/) ?? s.match(/[?&]q=(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/);
  if (url) return validate(Number(url[1]), Number(url[2]));

  let parts: string[] | null = null;
  if (s.includes(',')) {
    const p = s.split(',');
    if (p.length === 2) parts = p;
  }
  if (!parts) {
    // Split where a hemisphere letter ends the first component (40°N 74°W), or
    // between two plain numbers ("40.7 -74.0").
    const m = s.match(/^(.*?\d.*?[NS])\s*(.+)$/);
    if (m && /\d/.test(m[1]) && /\d/.test(m[2])) parts = [m[1], m[2]];
    else {
      const m2 = s.match(/^([NS]\s*[^NSEW]+)([EW].+)$/);
      if (m2) parts = [m2[1], m2[2]];
    }
  }
  if (!parts) {
    const tokens = s.split(/\s+/);
    if (tokens.length === 2) parts = tokens;
  }
  if (!parts) return null;
  const a = parseComponent(parts[0]);
  const b = parseComponent(parts[1]);
  if (!a || !b) return null;
  // Allow "74W 40N" ordering when hemispheres say so.
  if ((a.hemi === 'E' || a.hemi === 'W') && (b.hemi === 'N' || b.hemi === 'S')) {
    return validate(b.value, a.value);
  }
  return validate(a.value, b.value);
}

function validate(lat: number, lon: number): LatLon | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat, lon };
}

export function formatLatLon(p: LatLon, digits = 5): string {
  return `${p.lat.toFixed(digits)}, ${p.lon.toFixed(digits)}`;
}

export function formatDistance(m: number): string {
  if (!Number.isFinite(m)) return '—';
  if (m < 1000) return `${Math.round(m)} m`;
  if (m < 10_000) return `${(m / 1000).toFixed(2)} km`;
  return `${(m / 1000).toFixed(1)} km`;
}

const POINTS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];

/** 16-point compass name for a bearing, e.g. 237 → "SW". */
export function cardinal(deg: number): string {
  return POINTS[Math.round(norm360(deg) / 22.5) % 16];
}

export function formatBearing(deg: number): string {
  const whole = Math.round(norm360(deg)) % 360;
  return `${String(whole).padStart(3, '0')}° ${cardinal(deg)}`;
}
