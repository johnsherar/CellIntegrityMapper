// Cuts the masts downloaded by download-masts.mjs into the same 0.25° map tiles as the
// cell files, so the app loads the masts around a search from its own site instead of
// asking the Overpass API:
//
//   <out>/manifest.json              the boxes covered, when they were downloaded, masts per
//                                    tile, packs
//   <out>/t/<row>/<col>.json         the masts of one square, as Overpass-style elements
//   <out>/p/<row>/<col>.<hash>.gz    the same masts, 20 × 20 squares to a file, for keeping
//                                    all of them on a phone (scripts/packs.mjs)
//   <out>/README.txt                 credit and licence
//
// Usage: node scripts/build-mast-tiles.mjs <masts.json> <output dir>
//
// The manifest's version is the newest download time, so a build with the same masts
// keeps the URLs (and browser caches) of the last one. Data © OpenStreetMap contributors,
// ODbL 1.0: the tiles are under the same licence.
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { encodeMasts, writePacks } from './packs.mjs';

export const TILE_DEG = 0.25;
export const FORMAT = 1;

export const ATTRIBUTION = {
  text: 'Masts and towers © OpenStreetMap contributors, available under the Open Database License (ODbL) 1.0.',
  source: 'https://www.openstreetmap.org/copyright',
  license: 'https://opendatacommons.org/licenses/odbl/1-0/',
  changes: 'Communication masts and towers only, with the tags the app reads; split into 0.25° map tiles.',
};

/** A time as a compact version string, e.g. 20261214T040000Z. */
const compact = (iso) => new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');

export function buildMastTiles({ input, outDir, now = new Date(), log = () => {} }) {
  if (!existsSync(input)) throw new Error(`No mast download at ${input}.`);
  const raw = JSON.parse(readFileSync(input, 'utf8'));
  if (raw.format !== 2 || !Array.isArray(raw.boxes)) throw new Error(`${input} is not a mast download.`);
  const boxes = raw.boxes.filter((b) => Array.isArray(b.box) && Array.isArray(b.elements) && !Number.isNaN(Date.parse(b.downloaded)));
  if (!boxes.length) throw new Error(`${input} holds no downloaded boxes.`);
  const times = boxes.map((b) => new Date(b.downloaded).toISOString()).sort();

  // Boxes share their edges, so a mast on one can come with both.
  const unique = new Map();
  for (const b of boxes) for (const e of b.elements) unique.set(`${e.type}/${e.id}`, e);
  const tiles = new Map();
  for (const e of unique.values()) {
    if (!Number.isFinite(e.lat) || !Number.isFinite(e.lon)) continue;
    const key = `${Math.floor(e.lat / TILE_DEG)}/${Math.floor(e.lon / TILE_DEG)}`;
    if (!tiles.has(key)) tiles.set(key, []);
    tiles.get(key).push(e);
  }

  rmSync(outDir, { recursive: true, force: true });
  const counts = {};
  const packed = new Map();
  let masts = 0;
  for (const [key, list] of [...tiles].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const [row, col] = key.split('/');
    mkdirSync(join(outDir, 't', row), { recursive: true });
    list.sort((a, b) => a.lat - b.lat || a.lon - b.lon);
    writeFileSync(join(outDir, 't', row, `${col}.json`), JSON.stringify({ elements: list }));
    packed.set(key, encodeMasts(list));
    counts[key] = list.length;
    masts += list.length;
  }
  const packs = writePacks(outDir, packed);

  const manifest = {
    format: FORMAT,
    version: compact(times.at(-1)),
    generated: now.toISOString(),
    // Every box was downloaded at or after this time, the newest at `updated`.
    downloaded: times[0],
    updated: times.at(-1),
    tileDeg: TILE_DEG,
    boxes: boxes.map((b) => b.box),
    masts,
    attribution: ATTRIBUTION,
    packs,
    tiles: counts,
  };
  writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(manifest));
  writeFileSync(
    join(outDir, 'README.txt'),
    [
      'Communication masts and towers mapped in OpenStreetMap, as used by Cell Integrity Mapper.',
      '',
      ATTRIBUTION.text,
      `Copyright and licence: ${ATTRIBUTION.source}`,
      `Licence text: ${ATTRIBUTION.license}`,
      `Changes: ${ATTRIBUTION.changes}`,
      `Downloaded from the Overpass API between ${times[0]} and ${times.at(-1)}.`,
      `t/<row>/<col>.json holds the masts of one square, with row = floor(lat / ${TILE_DEG}) and col = floor(lon / ${TILE_DEG});`,
      `p/<row>/<col>.<hash>.gz those of ${packs.side} × ${packs.side} squares, to 5 decimal places.`,
      '',
    ].join('\n'),
  );
  log(
    `${masts.toLocaleString('en-US')} masts in ${tiles.size.toLocaleString('en-US')} tiles; ` +
      `${Object.keys(packs.files).length} packs, ${(packs.bytes / 1e6).toFixed(1)} MB`,
  );
  return manifest;
}

// ---- command line -----------------------------------------------------------------------

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [input, outDir] = process.argv.slice(2);
  if (!input || !outDir) {
    console.error('Usage: node scripts/build-mast-tiles.mjs <masts.json> <output dir>');
    process.exit(2);
  }
  let m;
  try {
    m = buildMastTiles({ input, outDir, log: (s) => console.log(s) });
  } catch (e) {
    // The app asks the Overpass API where the site has no mast tiles: not worth failing the build.
    rmSync(outDir, { recursive: true, force: true });
    console.log(`::warning::No OpenStreetMap mast tiles built, so the app asks the Overpass API for masts: ${String(e.message).replace(/[^A-Za-z0-9 _.,:;()[\]/'-]/g, ' ')}`);
    process.exit(0);
  }
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) {
    appendFileSync(
      summary,
      `### OpenStreetMap masts\n\n${m.masts.toLocaleString('en-US')} masts and towers in ${Object.keys(m.tiles).length.toLocaleString('en-US')} tiles, from ${m.boxes.length} boxes downloaded between ${m.downloaded} and ${m.updated}.\n`,
    );
  }
}
