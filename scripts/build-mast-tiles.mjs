// Cuts the masts downloaded by download-masts.mjs into the same 0.25° map tiles as the
// cell files, so the app loads the masts around a search from its own site instead of
// asking the Overpass API:
//
//   <out>/manifest.json         download date, the boxes covered, masts per tile
//   <out>/t/<row>/<col>.json    the masts of one square, as Overpass-style elements
//   <out>/README.txt            credit and licence
//
// Usage: node scripts/build-mast-tiles.mjs <masts.json> <output dir>
//
// Data © OpenStreetMap contributors, ODbL 1.0: the tiles are under the same licence.
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const TILE_DEG = 0.25;
export const FORMAT = 1;

export const ATTRIBUTION = {
  text: 'Masts and towers © OpenStreetMap contributors, available under the Open Database License (ODbL) 1.0.',
  source: 'https://www.openstreetmap.org/copyright',
  license: 'https://opendatacommons.org/licenses/odbl/1-0/',
  changes: 'Communication masts and towers only, with the tags the app reads; split into 0.25° map tiles.',
};

export function buildMastTiles({ input, outDir, now = new Date(), log = () => {} }) {
  if (!existsSync(input)) throw new Error(`No mast download at ${input}.`);
  const raw = JSON.parse(readFileSync(input, 'utf8'));
  if (!Array.isArray(raw.elements) || !Array.isArray(raw.boxes)) throw new Error(`${input} is not a mast download.`);

  const tiles = new Map();
  for (const e of raw.elements) {
    if (!Number.isFinite(e.lat) || !Number.isFinite(e.lon)) continue;
    const key = `${Math.floor(e.lat / TILE_DEG)}/${Math.floor(e.lon / TILE_DEG)}`;
    if (!tiles.has(key)) tiles.set(key, []);
    tiles.get(key).push(e);
  }

  rmSync(outDir, { recursive: true, force: true });
  const counts = {};
  let masts = 0;
  for (const [key, list] of [...tiles].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const [row, col] = key.split('/');
    mkdirSync(join(outDir, 't', row), { recursive: true });
    list.sort((a, b) => a.lat - b.lat || a.lon - b.lon);
    writeFileSync(join(outDir, 't', row, `${col}.json`), JSON.stringify({ elements: list }));
    counts[key] = list.length;
    masts += list.length;
  }

  const manifest = {
    format: FORMAT,
    version: now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z'),
    generated: now.toISOString(),
    downloaded: raw.downloaded,
    tileDeg: TILE_DEG,
    boxes: raw.boxes,
    masts,
    attribution: ATTRIBUTION,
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
      `Downloaded from the Overpass API on ${raw.downloaded}.`,
      '',
    ].join('\n'),
  );
  log(`${masts.toLocaleString('en-US')} masts in ${tiles.size.toLocaleString('en-US')} tiles`);
  return manifest;
}

// ---- command line -----------------------------------------------------------------------

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [input, outDir] = process.argv.slice(2);
  if (!input || !outDir) {
    console.error('Usage: node scripts/build-mast-tiles.mjs <masts.json> <output dir>');
    process.exit(2);
  }
  const m = buildMastTiles({ input, outDir, log: (s) => console.log(s) });
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) {
    appendFileSync(
      summary,
      `### OpenStreetMap masts\n\n${m.masts.toLocaleString('en-US')} masts and towers in ${Object.keys(m.tiles).length.toLocaleString('en-US')} tiles, downloaded ${m.downloaded}.\n`,
    );
  }
}
