/**
 * A stand-in for this site's daily OpenCelliD files: manifest.json plus 0.25° tiles, laid
 * out as scripts/build-ocid-tiles.mjs writes them. Shared by the unit and browser tests.
 */
import { destination } from '../../src/lib/geo';
import type { DailyManifest } from '../../src/providers/daily';

export const DAILY_HEADER = 'radio,mcc,net,area,cell,unit,lon,lat,range,samples,updated';

/** One site as tile rows: three LTE sectors 400 m out from `at`. */
export function dailySite(at: { lat: number; lon: number }, mcc: number, mnc: number, enb: number): string[] {
  return [0, 120, 240].map((az, i) => {
    const p = destination(at, az, 400);
    return `LTE,${mcc},${mnc},100,${enb * 256 + i + 1},${i + 1},${p.lon.toFixed(5)},${p.lat.toFixed(5)},1500,20,1765000000`;
  });
}

export interface DailyFixture {
  manifest: DailyManifest;
  /** Uncompressed tile text by path below `ocid/`, e.g. "t/159/-420.csv.gz". */
  files: Map<string, string>;
}

/** Cuts tile rows into 0.25° tiles and writes the manifest that lists them. */
export function dailyFixture(rows: string[], label = 'the United States'): DailyFixture {
  const tiles = new Map<string, string[]>();
  for (const r of rows) {
    const f = r.split(',');
    const key = `${Math.floor(Number(f[7]) / 0.25)}/${Math.floor(Number(f[6]) / 0.25)}`;
    tiles.set(key, [...(tiles.get(key) ?? []), r]);
  }
  const files = new Map<string, string>();
  const counts: Record<string, number> = {};
  for (const [key, list] of tiles) {
    files.set(`t/${key}.csv.gz`, `${DAILY_HEADER}\n${list.join('\n')}\n`);
    counts[key] = list.length;
  }
  const manifest: DailyManifest = {
    format: 1,
    // Midday UTC, so the date reads Dec 17 in nearly every time zone.
    version: '20261217T120500Z',
    generated: '2026-12-17T12:05:00Z',
    label,
    tileDeg: 0.25,
    columns: DAILY_HEADER.split(','),
    cells: rows.length,
    files: [{ name: '310.csv.gz', rows: rows.length, kept: rows.length, downloaded: '2026-12-17T12:00:00Z' }],
    tiles: counts,
  };
  return { manifest, files };
}
