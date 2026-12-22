// Bundles a data set's map tiles into packs, so a phone can keep the whole country with
// under two hundred requests instead of some 20,000 (src/lib/nationwide.ts downloads them,
// src/lib/packs.ts reads them):
//
//   <out>/p/<row>/<col>.<hash>.gz    the tiles of one square of 20 × 20 tiles (5°)
//
// A pack is gzipped text: a line "pack 1", then for each tile a line "#<row>/<col>"
// followed by the tile's own lines, and "#end" last. Its name carries a hash of the text,
// so a pack never changes under the same name and an update downloads only new ones.
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

export const PACK_FORMAT = 1;
/** Tiles along each side of a pack. */
export const PACK_SIDE = 20;

const DAY_S = 86_400;

/**
 * One tile's cells, from its CSV rows (radio, mcc, net, area, cell, unit, lon, lat, range,
 * samples, updated), as 11 lines: one per column, its values separated by commas. Values
 * that repeat, as neighbours' do, come out blank, and like values sit together, so this
 * is about 40% smaller than the rows once compressed:
 *
 * - radio, mcc and net: blank when the same as in the row before;
 * - area and cell: the difference from the row before;
 * - lon and lat: hundred-thousandths of a degree from the tile's south-west corner, again
 *   as the difference from the row before;
 * - unit, range and samples: as they are;
 * - updated: the day, counted from 1970 (the CSV has the second).
 *
 * In the number columns, blank stands for 0, which also stands for unknown.
 */
export function encodeCells(rows, row, col, tileDeg) {
  const columns = Array.from({ length: 11 }, () => []);
  const west = Math.round(col * tileDeg * 1e5);
  const south = Math.round(row * tileDeg * 1e5);
  let before = ['', '', '', 0, 0, 0, 0, 0, 0, 0, 0];
  for (const text of rows) {
    const f = text.split(',');
    const now = [f[0], f[1], f[2], ...f.slice(3).map(Number)];
    now[6] = Math.round(now[6] * 1e5) - west;
    now[7] = Math.round(now[7] * 1e5) - south;
    now[10] = Math.floor(now[10] / DAY_S);
    now.forEach((v, i) => {
      if (i < 3) columns[i].push(v === before[i] ? '' : v);
      else columns[i].push((i === 3 || i === 4 || i === 6 || i === 7 ? v - before[i] : v) || '');
    });
    before = now;
  }
  return columns.map((c) => c.join(',')).join('\n');
}

/** One tile's masts: its Overpass-style elements as JSON, on one line, to 5 decimal places (1 m). */
export function encodeMasts(elements) {
  const round = (v) => Math.round(v * 1e5) / 1e5;
  return JSON.stringify([...elements].sort((a, b) => a.id - b.id).map((e) => ({ ...e, lat: round(e.lat), lon: round(e.lon) })));
}

/** The text of a pack: `tiles` as [key, lines] pairs. */
export const packText = (tiles) => `pack ${PACK_FORMAT}\n${tiles.map(([key, lines]) => `#${key}\n${lines}\n`).join('')}#end\n`;

/**
 * Packs `tiles` (tile key "row/col" → its lines) and hands each file to `write` as its
 * path and bytes. Returns the list of packs for the data set's manifest.
 */
export function makePacks(tiles, write, side = PACK_SIDE) {
  const packs = new Map();
  const at = [...tiles.keys()].map((key) => ({ key, row: Number(key.split('/')[0]), col: Number(key.split('/')[1]) }));
  // Neighbouring tiles share networks and area codes, so they compress best side by side.
  for (const t of at.sort((a, b) => a.row - b.row || a.col - b.col)) {
    const key = `${Math.floor(t.row / side)}/${Math.floor(t.col / side)}`;
    if (!packs.has(key)) packs.set(key, []);
    packs.get(key).push([t.key, tiles.get(t.key)]);
  }
  const files = {};
  let bytes = 0;
  for (const [key, list] of packs) {
    const text = packText(list);
    const hash = createHash('sha256').update(text).digest('hex').slice(0, 12);
    const gz = gzipSync(text, { level: 9 });
    write(`p/${key}.${hash}.gz`, gz);
    files[key] = [hash, gz.length];
    bytes += gz.length;
  }
  return { format: PACK_FORMAT, side, bytes, files };
}

/** makePacks, writing the files under `outDir`. */
export function writePacks(outDir, tiles) {
  return makePacks(tiles, (path, data) => {
    mkdirSync(join(outDir, path, '..'), { recursive: true });
    writeFileSync(join(outDir, path), data);
  });
}
