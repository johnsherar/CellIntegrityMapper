// Cuts OpenCelliD country exports (e.g. 310.csv.gz) into small map tiles that the app
// downloads from its own site, so it needs no API key and has no request limits:
//
//   <out>/manifest.json              what is there: date, files, cells per tile, packs
//   <out>/t/<row>/<col>.csv.gz       the cells of one 0.25° × 0.25° square
//   <out>/p/<row>/<col>.<hash>.gz    the same cells, 20 × 20 squares to a file, for keeping
//                                    all of them on a phone (scripts/packs.mjs)
//   <out>/README.txt                 credit, license and the changes made
//
// Usage: node scripts/build-ocid-tiles.mjs <input dir> <output dir> [--label "United States"]
//
// The input files are OpenCelliD's own CSV exports (with or without a header row). A
// `<name>.json` next to a file, written by download-ocid.mjs, records when it was downloaded.
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createGunzip, gzipSync } from 'node:zlib';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { encodeCells, writePacks } from './packs.mjs';

/** Tile size in degrees: about 28 km north–south and 21 km east–west in the middle of the US. */
export const TILE_DEG = 0.25;
export const FORMAT = 1;
/** Columns of every tile, in this order. */
export const COLUMNS = ['radio', 'mcc', 'net', 'area', 'cell', 'unit', 'lon', 'lat', 'range', 'samples', 'updated'];
/** Column order of OpenCelliD exports that have no header row. */
const DUMP_COLUMNS = ['radio', 'mcc', 'net', 'area', 'cell', 'unit', 'lon', 'lat', 'range', 'samples', 'changeable', 'created', 'updated', 'averageSignal'];
/** Radios the app shows; NB-IoT and anything else is left out. */
const RADIOS = new Set(['GSM', 'UMTS', 'CDMA', 'LTE', 'NR']);

export const ATTRIBUTION = {
  text: 'Cell tower data from OpenCelliD, licensed under CC BY-SA 4.0.',
  source: 'https://opencellid.org',
  license: 'https://creativecommons.org/licenses/by-sa/4.0/',
  changes:
    'Split into 0.25° map tiles; NB-IoT rows and the changeable, created and averageSignal columns removed; coordinates rounded to 5 decimal places. The packs hold the same cells by column, with "updated" rounded down to the day.',
};

const INT = /^-?\d+$/;

/** Integer text, or '' when missing, not an integer, or below `min`. */
function intText(v, min) {
  const t = (v ?? '').trim();
  return INT.test(t) && Number(t) >= min ? String(Number(t)) : '';
}

/** Rounds to 5 decimals (about 1 m) and drops trailing zeros. */
function coord(v) {
  return String(Math.round(v * 1e5) / 1e5);
}

/** Column index per name, from a header row or the export's fixed order. */
export function columnIndex(header) {
  const cols = (header ?? DUMP_COLUMNS).map((c) => c.trim().toLowerCase());
  const idx = {};
  for (const name of ['radio', 'mcc', 'net', 'area', 'cell', 'unit', 'lon', 'lat', 'range', 'samples', 'updated']) {
    idx[name] = cols.indexOf(name.toLowerCase());
  }
  for (const need of ['radio', 'mcc', 'net', 'cell', 'lon', 'lat']) {
    if (idx[need] < 0) throw new Error(`Missing column "${need}" in the header.`);
  }
  return idx;
}

/**
 * One export row to a tile row, or null when it is unusable (unknown radio, no cell id,
 * impossible coordinates). Returns the tile it belongs to and the line to write.
 */
export function convertRow(fields, idx) {
  const radio = (fields[idx.radio] ?? '').trim().toUpperCase();
  if (!RADIOS.has(radio)) return null;
  const mcc = intText(fields[idx.mcc], 0);
  const net = intText(fields[idx.net], 0);
  const cell = intText(fields[idx.cell], 0);
  if (!mcc || !net || !cell) return null;
  const lat = Number(fields[idx.lat]);
  const lon = Number(fields[idx.lon]);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  if (lat === 0 && lon === 0) return null;
  const get = (name, min) => (idx[name] >= 0 ? intText(fields[idx[name]], min) : '');
  const updated = get('updated', 0);
  return {
    row: Math.floor(lat / TILE_DEG),
    col: Math.floor(lon / TILE_DEG),
    mcc: Number(mcc),
    updated: updated ? Number(updated) : 0,
    line: [radio, mcc, net, get('area', 0), cell, get('unit', 0), coord(lon), coord(lat), get('range', 0), get('samples', 0), updated].join(','),
  };
}

/** Lines of a .csv or .csv.gz file. */
function lines(path) {
  let stream = createReadStream(path);
  if (path.endsWith('.gz')) stream = stream.pipe(createGunzip());
  return createInterface({ input: stream, crlfDelay: Infinity });
}

/** When a file was downloaded: from its download-ocid.mjs note, else the file time. */
function downloadedAt(path) {
  const note = path.replace(/\.csv(\.gz)?$/, '.json');
  if (existsSync(note)) {
    try {
      const v = JSON.parse(readFileSync(note, 'utf8')).downloaded;
      if (v) return v;
    } catch {
      /* fall back to the file time */
    }
  }
  return statSync(path).mtime.toISOString();
}

/**
 * Reads every .csv/.csv.gz file in `inDir` and writes the tiles, manifest and README to
 * `outDir` (replacing what was there). Returns the manifest.
 */
export async function buildTiles({ inDir, outDir, label = '', now = new Date(), log = () => {} }) {
  const names = readdirSync(inDir)
    .filter((n) => /\.csv(\.gz)?$/i.test(n))
    .sort();
  if (!names.length) throw new Error(`No .csv or .csv.gz files in ${inDir}.`);

  /** Tile key "row/col" → lines. */
  const tiles = new Map();
  const files = [];
  const mccs = new Set();
  let newest = 0;
  for (const name of names) {
    const path = join(inDir, name);
    let idx = null;
    let rows = 0;
    let kept = 0;
    for await (const raw of lines(path)) {
      const line = raw.trim();
      if (!line) continue;
      const fields = line.split(',');
      if (!idx) {
        if (fields[0].trim().toLowerCase() === 'radio') {
          idx = columnIndex(fields);
          continue;
        }
        idx = columnIndex(null);
      }
      rows++;
      const r = convertRow(fields, idx);
      if (!r) continue;
      kept++;
      const key = `${r.row}/${r.col}`;
      const list = tiles.get(key);
      if (list) list.push(r.line);
      else tiles.set(key, [r.line]);
      if (r.updated > newest) newest = r.updated;
      mccs.add(r.mcc);
    }
    files.push({ name, rows, kept, downloaded: downloadedAt(path) });
    log(`${name}: ${rows.toLocaleString('en-US')} rows, ${kept.toLocaleString('en-US')} kept`);
  }

  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(join(outDir, 't'), { recursive: true });
  const header = COLUMNS.join(',');
  const counts = {};
  let cells = 0;
  let bytes = 0;
  const keys = [...tiles.keys()].sort();
  const packed = new Map();
  for (const key of keys) {
    const list = tiles.get(key);
    // Sorted rows (by radio, then network) compress well.
    list.sort();
    const [row, col] = key.split('/');
    packed.set(key, encodeCells(list, Number(row), Number(col), TILE_DEG));
    mkdirSync(join(outDir, 't', row), { recursive: true });
    const gz = gzipSync(`${header}\n${list.join('\n')}\n`, { level: 9 });
    writeFileSync(join(outDir, 't', row, `${col}.csv.gz`), gz);
    counts[key] = list.length;
    cells += list.length;
    bytes += gz.length;
  }
  const packs = writePacks(outDir, packed);

  const manifest = {
    format: FORMAT,
    version: now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z'),
    generated: now.toISOString(),
    label,
    tileDeg: TILE_DEG,
    columns: COLUMNS,
    cells,
    bytes,
    newest: newest ? new Date(newest * 1000).toISOString() : null,
    mccs: [...mccs].sort((a, b) => a - b),
    files,
    attribution: ATTRIBUTION,
    packs,
    tiles: counts,
  };
  writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(manifest));
  writeFileSync(
    join(outDir, 'README.txt'),
    [
      `${ATTRIBUTION.text}`,
      `Source: ${ATTRIBUTION.source}`,
      `License: ${ATTRIBUTION.license}`,
      `Changes: ${ATTRIBUTION.changes}`,
      '',
      `Built ${manifest.generated} from ${files.map((f) => `${f.name} (downloaded ${f.downloaded})`).join(', ')}.`,
      `Files: manifest.json lists every tile; t/<row>/<col>.csv.gz holds the cells with`,
      `row = floor(lat / ${TILE_DEG}) and col = floor(lon / ${TILE_DEG}). Columns: ${header}.`,
      `"updated" is when OpenCelliD last saw the cell, in seconds since 1970 (UTC).`,
      `p/<row>/<col>.<hash>.gz holds the tiles of a square of ${packs.side} × ${packs.side}, by column; scripts/packs.mjs in the`,
      `project's repository describes the layout.`,
      '',
    ].join('\n'),
  );
  log(
    `${cells.toLocaleString('en-US')} cells in ${keys.length.toLocaleString('en-US')} tiles, ${(bytes / 1e6).toFixed(1)} MB; ` +
      `${Object.keys(packs.files).length} packs, ${(packs.bytes / 1e6).toFixed(1)} MB`,
  );
  return manifest;
}

// ---- command line -----------------------------------------------------------------------

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const labelAt = args.indexOf('--label');
  const label = labelAt >= 0 ? args.splice(labelAt, 2)[1] : '';
  const [inDir, outDir] = args;
  if (!inDir || !outDir) {
    console.error('Usage: node scripts/build-ocid-tiles.mjs <input dir> <output dir> [--label "United States"]');
    process.exit(2);
  }
  try {
    const m = await buildTiles({ inDir, outDir, label, log: (s) => console.log(s) });
    const summary = process.env.GITHUB_STEP_SUMMARY;
    if (summary) {
      const rows = m.files.map((f) => `| ${f.name} | ${f.downloaded} | ${f.rows.toLocaleString('en-US')} | ${f.kept.toLocaleString('en-US')} |`);
      writeFileSync(
        summary,
        [
          '### OpenCelliD daily files',
          '',
          `${m.cells.toLocaleString('en-US')} cells in ${Object.keys(m.tiles).length.toLocaleString('en-US')} map tiles (${(m.bytes / 1e6).toFixed(1)} MB), and in ${Object.keys(m.packs.files).length} packs (${(m.packs.bytes / 1e6).toFixed(1)} MB).`,
          '',
          '| File | Downloaded | Rows | Kept |',
          '| --- | --- | ---: | ---: |',
          ...rows,
          '',
        ].join('\n'),
        { flag: 'a' },
      );
    }
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
