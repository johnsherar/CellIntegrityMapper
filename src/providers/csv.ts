/**
 * CSV import. Understands:
 *  - OpenCelliD bulk downloads (`cell_towers.csv`, per-MCC files, with or without header,
 *    optionally gzip-compressed) — positions are measurement centroids, so towers are
 *    estimated exactly as for the live API;
 *  - OpenCelliD API CSV output;
 *  - any "surveyed" table with latitude/longitude plus whatever else is known — carrier,
 *    technology, band, ARFCN, frequency, bandwidth, azimuth, beamwidth, height, range,
 *    site id. Rows sharing a site id (or exact coordinates) become one tower.
 */
import type { Cell, LatLon, LoadResult, Tech, Tower } from '../types';
import { distanceM } from '../lib/geo';
import { resolveBand } from '../lib/bands';
import { decodeCellId } from '../lib/cellid';
import { carrierFor, carrierKeyFor } from '../lib/operators';
import { estimateRangeM } from '../lib/propagation';
import { compareCells, groupMeasuredCells, type MeasuredCell } from '../lib/towers';

const RADIOS = new Set(['GSM', 'UMTS', 'LTE', 'NR', 'CDMA', 'NBIOT']);
const OCID_DUMP_COLUMNS = ['radio', 'mcc', 'net', 'area', 'cell', 'unit', 'lon', 'lat', 'range', 'samples', 'changeable', 'created', 'updated', 'averageSignal'];
const MAX_ROWS = 250_000;

/** Header aliases → canonical field. Keys are lower-case with non-alphanumerics removed. */
const ALIASES: Record<string, string> = {
  lat: 'lat', latitude: 'lat', y: 'lat',
  lon: 'lon', lng: 'lon', long: 'lon', longitude: 'lon', x: 'lon',
  radio: 'tech', tech: 'tech', technology: 'tech', rat: 'tech', networktype: 'tech', generation: 'tech', type: 'tech',
  mcc: 'mcc',
  mnc: 'mnc', net: 'mnc',
  carrier: 'carrier', operator: 'carrier', provider: 'carrier', network: 'carrier', licensee: 'carrier', brand: 'carrier',
  lac: 'area', tac: 'area', area: 'area',
  cid: 'cid', cell: 'cid', cellid: 'cid', ci: 'cid', eci: 'cid', nci: 'cid',
  pci: 'pci', psc: 'pci', unit: 'pci', bsic: 'pci',
  band: 'band', bandnumber: 'band',
  arfcn: 'arfcn', earfcn: 'arfcn', uarfcn: 'arfcn', nrarfcn: 'arfcn', channel: 'arfcn', dlarfcn: 'arfcn',
  freq: 'freq', frequency: 'freq', freqmhz: 'freq', frequencymhz: 'freq', dlfreq: 'freq', dlfrequency: 'freq',
  bandwidth: 'bw', bw: 'bw', bandwidthmhz: 'bw', channelbandwidth: 'bw', bwmhz: 'bw',
  azimuth: 'azimuth', az: 'azimuth', bearing: 'azimuth', direction: 'azimuth', azimuthdeg: 'azimuth',
  beamwidth: 'beamwidth', hbw: 'beamwidth', horizontalbeamwidth: 'beamwidth',
  height: 'height', agl: 'height', antennaheight: 'height', heightm: 'height', heightagl: 'height',
  range: 'range', radius: 'range', rangem: 'range',
  site: 'site', siteid: 'site', tower: 'site', towerid: 'site', enb: 'site', gnb: 'site', enodeb: 'site', gnodeb: 'site', enbid: 'site', gnbid: 'site',
  name: 'name', sitename: 'name',
  samples: 'samples',
  updated: 'updated',
  averagesignal: 'signal', averagesignalstrength: 'signal',
};

/** Splits one CSV line, honouring double-quoted fields. */
export function splitCsvLine(line: string, delim: string): string[] {
  if (!line.includes('"')) return line.split(delim);
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else quoted = false;
      } else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delim) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

function detectDelimiter(line: string): string {
  const counts = [',', ';', '\t', '|'].map((d) => [d, line.split(d).length] as const);
  counts.sort((a, b) => b[1] - a[1]);
  return counts[0][0];
}

export function parseTech(raw: string | undefined, band?: string): Tech | null {
  const s = (raw ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!s) return band && /^n\d/i.test(band) ? 'NR' : null;
  if (s === 'NBIOT') return null;
  if (/^(NR|5G|5GNR|NRSA|NRNSA)/.test(s)) return 'NR';
  if (/^(LTE|4G|EUTRA|EUTRAN|LTEA)/.test(s)) return 'LTE';
  if (/^(UMTS|WCDMA|3G|HSPA|HSDPA|HSUPA|TDSCDMA)/.test(s)) return 'UMTS';
  if (/^(GSM|2G|EDGE|GPRS)/.test(s)) return 'GSM';
  if (/^(CDMA|EVDO|1X|1XRTT)/.test(s)) return 'CDMA';
  return null;
}

const num = (v: string | undefined): number | undefined => {
  if (v === undefined) return undefined;
  const t = v.trim();
  if (!t) return undefined;
  const n = Number(t);
  return Number.isFinite(n) ? n : undefined;
};

/** Normalises frequency to MHz (accepts kHz, MHz or GHz). */
function freqMHz(v: number | undefined): number | undefined {
  if (v === undefined || v <= 0) return undefined;
  if (v > 200_000) return v / 1000; // kHz
  if (v < 100) return v * 1000; // GHz
  return v;
}

/** Normalises bandwidth to MHz (accepts kHz or MHz). */
function bandwidthMHz(v: number | undefined): number | undefined {
  if (v === undefined || v <= 0) return undefined;
  return v >= 1000 ? v / 1000 : v;
}

export interface CsvImportResult extends LoadResult {
  rows: number;
  kept: number;
  format: 'opencellid' | 'surveyed';
}

interface Parser {
  format: 'opencellid' | 'surveyed';
  measured: MeasuredCell[];
  surveyed: Map<string, { pos: LatLon; name?: string; height?: number; cells: Cell[] }>;
  handle(fields: string[]): boolean;
}

function makeParser(header: string[] | null, center: LatLon | null, maxDistM: number): Parser {
  const measured: MeasuredCell[] = [];
  const surveyed = new Map<string, { pos: LatLon; name?: string; height?: number; cells: Cell[] }>();
  const near = (p: LatLon) => !center || distanceM(center, p) <= maxDistM;

  // Column index per canonical field.
  const idx: Record<string, number> = {};
  const cols = header ?? OCID_DUMP_COLUMNS;
  cols.forEach((h, i) => {
    const key = ALIASES[h.toLowerCase().replace(/[^a-z0-9]/g, '')];
    if (key && idx[key] === undefined) idx[key] = i;
  });
  if (idx.lat === undefined || idx.lon === undefined) {
    throw new Error('The CSV needs latitude and longitude columns (e.g. "lat" and "lon").');
  }
  const lower = cols.map((c) => c.toLowerCase());
  const isOcid =
    !header ||
    (lower.includes('net') && lower.includes('area') && lower.includes('cell')) ||
    (lower.includes('cellid') && lower.includes('samples') && lower.includes('changeable'));

  const get = (f: string[], k: string): string | undefined => (idx[k] === undefined ? undefined : f[idx[k]]);
  let seq = 0;

  return {
    format: isOcid ? 'opencellid' : 'surveyed',
    measured,
    surveyed,
    handle(f: string[]): boolean {
      const lat = num(get(f, 'lat'));
      const lon = num(get(f, 'lon'));
      if (lat === undefined || lon === undefined || Math.abs(lat) > 90 || Math.abs(lon) > 180) return false;
      if (!near({ lat, lon })) return false;
      const bandRaw = get(f, 'band')?.trim() || undefined;
      const tech = parseTech(get(f, 'tech'), bandRaw) ?? (isOcid ? null : 'LTE');
      if (!tech) return false;
      const mcc = num(get(f, 'mcc')) ?? 0;
      const mnc = num(get(f, 'mnc')) ?? 0;
      const cid = num(get(f, 'cid'));
      if (isOcid) {
        if (cid === undefined) return false;
        measured.push({
          tech,
          lat,
          lon,
          mcc,
          mnc,
          area: num(get(f, 'area')),
          cid,
          rangeM: num(get(f, 'range')),
          samples: num(get(f, 'samples')),
          avgSignalDbm: num(get(f, 'signal')) || undefined,
          pci: num(get(f, 'pci')) || undefined,
          band: bandRaw,
          arfcn: num(get(f, 'arfcn')),
          bandwidthMHz: bandwidthMHz(num(get(f, 'bw'))),
          updated: get(f, 'updated'),
        });
        return true;
      }
      // Surveyed row: the coordinates are the antenna position.
      const carrierRaw = get(f, 'carrier')?.trim();
      const { carrier, carrierKey } = carrierRaw
        ? { carrier: carrierRaw, carrierKey: carrierKeyFor(carrierRaw) }
        : mcc
          ? carrierFor(mcc, mnc)
          : { carrier: 'Unknown carrier', carrierKey: 'unknown' };
      const { band, freqMHz: f0 } = resolveBand(tech, {
        band: bandRaw,
        arfcn: num(get(f, 'arfcn')),
        freqMHz: freqMHz(num(get(f, 'freq'))),
        mcc,
      });
      const az = num(get(f, 'azimuth'));
      const height = num(get(f, 'height'));
      const site = get(f, 'site')?.trim();
      const towerKey = site ? `site:${site}` : `pos:${lat.toFixed(5)},${lon.toFixed(5)}`;
      const ids = cid !== undefined ? decodeCellId(tech, cid) : undefined;
      const range = num(get(f, 'range'));
      const cell: Cell = {
        id: `csv:${seq++}`,
        towerId: `csv:${towerKey}`,
        tech,
        mcc,
        mnc,
        carrier,
        carrierKey,
        area: num(get(f, 'area')),
        cid,
        siteId: ids?.siteId,
        sector: ids?.sector,
        pci: num(get(f, 'pci')),
        azimuth: az === undefined || az < 0 ? null : az % 360,
        beamwidth: az === undefined ? undefined : (num(get(f, 'beamwidth')) ?? 65),
        rangeM: range && range > 0 ? range : estimateRangeM(tech, f0),
        rangeEstimated: !(range && range > 0),
        band,
        freqMHz: f0,
        bandwidthMHz: bandwidthMHz(num(get(f, 'bw'))),
        arfcn: num(get(f, 'arfcn')),
        heightM: height,
        samples: num(get(f, 'samples')),
      };
      const t = surveyed.get(towerKey);
      if (t) {
        t.cells.push(cell);
        t.height = Math.max(t.height ?? 0, height ?? 0) || undefined;
      } else {
        surveyed.set(towerKey, { pos: { lat, lon }, name: get(f, 'name')?.trim() || site, height, cells: [cell] });
      }
      return true;
    },
  };
}

/** Reads a File/Blob line by line, decompressing .gz transparently. */
async function* lines(file: Blob & { name?: string }): AsyncGenerator<string> {
  let stream: ReadableStream<Uint8Array> = file.stream();
  const gz = /\.gz$/i.test(file.name ?? '');
  if (gz) {
    if (typeof DecompressionStream === 'undefined') throw new Error('This browser cannot read .gz files; unzip it first.');
    stream = stream.pipeThrough(new DecompressionStream('gzip') as unknown as TransformStream<Uint8Array, Uint8Array>);
  }
  const reader = stream.pipeThrough(new TextDecoderStream() as unknown as TransformStream<Uint8Array, string>).getReader();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value;
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      yield buf.slice(0, nl).replace(/\r$/, '');
      buf = buf.slice(nl + 1);
    }
  }
  if (buf) yield buf.replace(/\r$/, '');
}

export async function importCsv(
  file: Blob & { name?: string },
  center: LatLon | null,
  maxDistKm: number,
  onProgress?: (rows: number, kept: number) => void,
): Promise<CsvImportResult> {
  let parser: Parser | null = null;
  let delim = ',';
  let rows = 0;
  let kept = 0;
  let truncated = false;
  for await (const line of lines(file)) {
    if (!line.trim()) continue;
    if (!parser) {
      delim = detectDelimiter(line);
      const first = splitCsvLine(line, delim).map((s) => s.trim().replace(/^\uFEFF/, ''));
      if (RADIOS.has(first[0]?.toUpperCase())) {
        // Header-less OpenCelliD dump: this line is data.
        parser = makeParser(null, center, maxDistKm * 1000);
      } else {
        parser = makeParser(first, center, maxDistKm * 1000);
        continue;
      }
    }
    rows++;
    if (parser.handle(splitCsvLine(line, delim))) kept++;
    if (kept >= MAX_ROWS) {
      truncated = true;
      break;
    }
    if (rows % 25_000 === 0) {
      onProgress?.(rows, kept);
      await new Promise((r) => setTimeout(r, 0));
    }
  }
  if (!parser) throw new Error('The file is empty.');
  onProgress?.(rows, kept);

  let towers: Tower[];
  if (parser.format === 'opencellid') {
    towers = groupMeasuredCells(parser.measured, 'csv');
  } else {
    towers = [...parser.surveyed.entries()].map(([key, t]) => ({
      id: `csv:${key}`,
      source: 'csv' as const,
      lat: t.pos.lat,
      lon: t.pos.lon,
      name: t.name,
      heightM: t.height,
      positionEstimated: false,
      cells: t.cells.map((c) => ({ ...c, heightM: c.heightM ?? t.height })).sort(compareCells),
    }));
  }
  const notes = [
    `Imported ${kept.toLocaleString()} of ${rows.toLocaleString()} rows${center ? ` within ${maxDistKm} km` : ''} → ${towers.length.toLocaleString()} towers.`,
  ];
  if (truncated) notes.push(`Stopped after ${MAX_ROWS.toLocaleString()} matching rows; set a smaller import radius.`);
  if (kept === 0 && center) notes.push('No rows fell inside the import radius. Move the map to the file’s area or raise the radius.');
  return { towers, notes, rows, kept, format: parser.format };
}
