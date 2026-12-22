/**
 * Packs for the fake sites: every tile of a fixture in the files a device keeps, made by
 * the script that makes the real ones (scripts/packs.mjs).
 */
import { encodeCells, encodeMasts, makePacks } from '../../scripts/packs.mjs';
import type { MastManifest } from '../../src/providers/osm';
import type { DailyFixture } from './daily';

export interface Packed<M> {
  manifest: M;
  /** Pack files by path below the data folder, e.g. "p/7/-21.0123456789ab.gz". */
  packs: Map<string, Uint8Array>;
}

/** The daily files of `fx`, packed. */
export function packedDaily(fx: DailyFixture): Packed<DailyFixture['manifest']> {
  const packs = new Map<string, Uint8Array>();
  const tiles = new Map(
    Object.keys(fx.manifest.tiles).map((key) => {
      const [row, col] = key.split('/').map(Number);
      const rows = fx.files.get(`t/${key}.csv.gz`)!.trimEnd().split('\n').slice(1).sort();
      return [key, encodeCells(rows, row, col, fx.manifest.tileDeg)];
    }),
  );
  return { manifest: { ...fx.manifest, packs: makePacks(tiles, (path, data) => packs.set(path, data)) }, packs };
}

export interface FakeMast {
  id: number;
  lat: number;
  lon: number;
  tags?: Record<string, string>;
}

/** Weekly masts for the lower 48, packed. */
export function packedMasts(masts: FakeMast[], updated: string): Packed<MastManifest> {
  const packs = new Map<string, Uint8Array>();
  const byTile = new Map<string, FakeMast[]>();
  for (const m of masts) {
    const key = `${Math.floor(m.lat / 0.25)}/${Math.floor(m.lon / 0.25)}`;
    byTile.set(key, [...(byTile.get(key) ?? []), m]);
  }
  const tiles = new Map([...byTile].map(([key, list]) => [key, encodeMasts(list.map((m) => ({ type: 'node', ...m })))]));
  const manifest: MastManifest = {
    format: 1,
    version: updated.replace(/[-:]/g, ''),
    updated,
    tileDeg: 0.25,
    boxes: [[24, -125, 50, -65]],
    masts: masts.length,
    tiles: Object.fromEntries([...byTile].map(([key, list]) => [key, list.length])),
    packs: makePacks(tiles, (path, data) => packs.set(path, data)),
  };
  return { manifest, packs };
}
