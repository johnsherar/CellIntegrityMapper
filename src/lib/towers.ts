import type { Cell, LatLon, SourceId, Tech, Tower } from '../types';
import { decodeCellId } from './cellid';
import { bearingDeg, distanceM } from './geo';
import { measuredCarrier } from './operators';
import { estimateRangeM } from './propagation';
import { resolveBand } from './bands';

/** A crowd-sourced cell record whose position is the centroid of measurements. */
export interface MeasuredCell extends LatLon {
  tech: Tech;
  mcc: number;
  mnc: number;
  area?: number;
  cid: number;
  rangeM?: number;
  samples?: number;
  avgSignalDbm?: number;
  pci?: number;
  updated?: string;
  band?: string;
  arfcn?: number;
  bandwidthMHz?: number;
}

/** Below this centroid offset a sector direction cannot be inferred reliably. */
const MIN_AZIMUTH_OFFSET_M = 60;
/** Sites of the same carrier closer than this are treated as one tower. */
export const MERGE_RADIUS_M = 150;

/** Cells of one base station (eNB/gNB/BTS) with an estimated position. */
export interface Site extends LatLon {
  key: string;
  carrierKey: string;
  cells: Cell[];
  accuracyM: number;
}

/**
 * Groups crowd-sourced cells into towers.
 *
 * Cells are first grouped into sites by their eNB/gNB/BTS id. Crowd-sourced positions are
 * measurement centroids that lie out along each sector's beam, so the site is estimated as
 * the mean of its sectors' centroids and each sector's azimuth as the bearing from the site
 * to its centroid. Sites of the same carrier within {@link MERGE_RADIUS_M} (e.g. LTE and
 * NR on one mast) are then merged. Positions stay estimates and are flagged as such.
 */
export function groupMeasuredCells(input: MeasuredCell[], source: SourceId): Tower[] {
  const groups = new Map<string, MeasuredCell[]>();
  const seen = new Set<string>();
  for (const c of input) {
    const ident = `${c.tech}:${c.mcc}:${c.mnc}:${c.area ?? ''}:${c.cid}`;
    if (seen.has(ident)) continue;
    seen.add(ident);
    const { siteId } = decodeCellId(c.tech, c.cid);
    const areaPart = c.tech === 'LTE' || c.tech === 'NR' ? '' : `:${c.area ?? 0}`;
    const key = `${c.mcc}-${c.mnc}:${c.tech}:${siteId}${areaPart}`;
    const list = groups.get(key);
    if (list) list.push(c);
    else groups.set(key, [c]);
  }

  const sites: Site[] = [];
  for (const [key, list] of groups) {
    const center = list.length > 1 ? meanPosition(list) : { lat: list[0].lat, lon: list[0].lon };
    const { carrier, carrierKey } = measuredCarrier(list[0].tech, list[0].mcc, list[0].mnc);
    const offsets = list.map((c) => distanceM(center, c));
    const accuracyM =
      list.length > 1
        ? Math.max(100, offsets.reduce((a, b) => a + b, 0) / offsets.length)
        : Math.min(2000, Math.max(150, list[0].rangeM ?? 1000));
    const cells: Cell[] = list.map((m, i) => {
      const { siteId, sector } = decodeCellId(m.tech, m.cid);
      const { band, freqMHz } = resolveBand(m.tech, { band: m.band, arfcn: m.arfcn, mcc: m.mcc });
      const directional = list.length > 1 && offsets[i] >= MIN_AZIMUTH_OFFSET_M;
      const dataRange = m.rangeM && m.rangeM > 0 ? m.rangeM : undefined;
      const rangeM = Math.min(
        20_000,
        Math.max(dataRange ?? estimateRangeM(m.tech, freqMHz), directional ? offsets[i] * 2 : 0),
      );
      return {
        id: `${source}:${m.tech}:${m.mcc}-${m.mnc}:${m.area ?? 0}:${m.cid}`,
        towerId: '',
        tech: m.tech,
        mcc: m.mcc,
        mnc: m.mnc,
        carrier,
        carrierKey,
        area: m.area,
        cid: m.cid,
        siteId,
        sector,
        pci: m.pci,
        azimuth: directional ? Math.round(bearingDeg(center, m)) % 360 : undefined,
        azimuthEstimated: directional,
        beamwidth: directional ? 65 : undefined,
        rangeM: Math.round(rangeM),
        rangeEstimated: dataRange === undefined,
        band,
        freqMHz,
        bandwidthMHz: m.bandwidthMHz,
        arfcn: m.arfcn,
        samples: m.samples,
        avgSignalDbm: m.avgSignalDbm,
        updated: m.updated,
        measuredAt: { lat: m.lat, lon: m.lon },
      };
    });
    sites.push({ key, carrierKey, lat: center.lat, lon: center.lon, cells, accuracyM });
  }
  return mergeSites(sites, source);
}

/** Grid used to find nearby towers while merging: ~220 m north–south. */
const GRID_DEG = 0.002;

/** Grid columns to look either side so that every point within MERGE_RADIUS_M is covered. */
function gridSpan(lat: number): number {
  const cos = Math.cos((Math.min(89.99, Math.abs(lat) + 0.01) * Math.PI) / 180);
  return Math.min(2000, Math.ceil(MERGE_RADIUS_M / (GRID_DEG * 110_000 * cos)));
}

/**
 * Merges sites of the same carrier that sit on (roughly) the same spot. Biggest first so a
 * well-measured site anchors the position, and each site joins the earliest-made tower in
 * reach. A grid index finds those towers without scanning them all, which keeps big
 * searches fast; `indexed: false` scans instead (tests compare the two).
 */
export function mergeSites(sites: Site[], source: SourceId, indexed = true): Tower[] {
  sites.sort((a, b) => b.cells.length - a.cells.length);
  const towers: (Tower & { weight: number; gridKey: string })[] = [];
  /** Grid key "carrier|row|col" → indexes of the towers in that square. */
  const grid = new Map<string, number[]>();
  const carrierOf = (t: Tower) => t.cells[0].carrierKey;

  const findHost = (s: Site): number => {
    if (!indexed) return towers.findIndex((t) => carrierOf(t) === s.carrierKey && distanceM(t, s) <= MERGE_RADIUS_M);
    const row = Math.floor(s.lat / GRID_DEG);
    const col = Math.floor(s.lon / GRID_DEG);
    const span = gridSpan(s.lat);
    let host = -1;
    for (let r = row - 1; r <= row + 1; r++) {
      for (let c = col - span; c <= col + span; c++) {
        for (const i of grid.get(`${s.carrierKey}|${r}|${c}`) ?? []) {
          if ((host < 0 || i < host) && distanceM(towers[i], s) <= MERGE_RADIUS_M) host = i;
        }
      }
    }
    return host;
  };
  /** Files tower `i` under the grid square of its current position. */
  const place = (i: number) => {
    const t = towers[i];
    const key = `${carrierOf(t)}|${Math.floor(t.lat / GRID_DEG)}|${Math.floor(t.lon / GRID_DEG)}`;
    if (key === t.gridKey) return;
    const old = grid.get(t.gridKey);
    const at = old ? old.indexOf(i) : -1;
    if (old && at >= 0) old.splice(at, 1);
    t.gridKey = key;
    const list = grid.get(key);
    if (list) list.push(i);
    else grid.set(key, [i]);
  };

  for (const s of sites) {
    const h = findHost(s);
    if (h >= 0) {
      const host = towers[h];
      const w = s.cells.length;
      host.lat = (host.lat * host.weight + s.lat * w) / (host.weight + w);
      host.lon = (host.lon * host.weight + s.lon * w) / (host.weight + w);
      host.weight += w;
      host.cells.push(...s.cells);
      host.positionAccuracyM = Math.min(host.positionAccuracyM ?? s.accuracyM, s.accuracyM);
      if (indexed) place(h);
    } else {
      towers.push({
        id: `${source}:${s.key}`,
        source,
        lat: s.lat,
        lon: s.lon,
        positionEstimated: true,
        positionAccuracyM: Math.round(s.accuracyM),
        cells: [...s.cells],
        weight: s.cells.length,
        gridKey: '',
      });
      if (indexed) place(towers.length - 1);
    }
  }
  return towers.map(({ weight: _w, gridKey: _g, ...t }) => {
    t.positionAccuracyM = Math.round(t.positionAccuracyM ?? 0);
    for (const c of t.cells) c.towerId = t.id;
    t.cells.sort(compareCells);
    return t;
  });
}

function meanPosition(points: LatLon[]): LatLon {
  let lat = 0;
  let lon = 0;
  for (const p of points) {
    lat += p.lat;
    lon += p.lon;
  }
  return { lat: lat / points.length, lon: lon / points.length };
}

const TECH_ORDER: Record<Tech, number> = { NR: 0, LTE: 1, UMTS: 2, CDMA: 3, GSM: 4 };

/** Orders cells: carrier, then newest technology first, then frequency, then azimuth. */
export function compareCells(a: Cell, b: Cell): number {
  return (
    a.carrier.localeCompare(b.carrier) ||
    TECH_ORDER[a.tech] - TECH_ORDER[b.tech] ||
    (a.freqMHz ?? 1e9) - (b.freqMHz ?? 1e9) ||
    (a.azimuth ?? 999) - (b.azimuth ?? 999) ||
    a.id.localeCompare(b.id)
  );
}

/** Distinct carriers on a tower, in display order. */
export function towerCarriers(t: Tower): string[] {
  return [...new Set(t.cells.map((c) => c.carrier))];
}
