// Builds the app's offline place list from the Census Bureau's gazetteer files (public
// domain): US cities, towns and other places, and ZIP code areas (ZCTAs), each with an
// interior point. The app searches them with no network request (src/providers/places.ts).
//
// Usage: node scripts/build-places.mjs <places gazetteer .txt> <ZCTA gazetteer .txt> <out dir>
//
// The inputs are the national files from
// https://www.census.gov/geographies/reference-files/time-series/geo/gazetteer-files.html
// (for example 2024_Gaz_place_national.txt and 2024_Gaz_zcta_national.txt, unzipped).
//
// Writes <out>/us-places.tsv (name, state, latitude, longitude, land area in km²; largest
// first) and <out>/us-zips.tsv (ZIP code, latitude, longitude; in order).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** The kind of place at the end of a gazetteer name, which the app leaves out. */
const KIND = / (city and borough|city|town|village|borough|CDP|comunidad|zona urbana|municipality|metro township|township|corporation|urban county|unified government|consolidated government|metropolitan government|metro government)$/;
/** City-county governments go by the city's name: Nashville-Davidson is Nashville. */
const CONSOLIDATED = new Set(['00', 'UC', 'UG', 'MG', 'CG']);

/** Rows of a tab-separated gazetteer file, keyed by its header. */
function readGazetteer(file) {
  const lines = readFileSync(file, 'utf8').split(/\r?\n/).filter((l) => l.trim());
  const header = lines[0].split('\t').map((h) => h.trim());
  return lines.slice(1).map((l) => {
    const cells = l.split('\t');
    return Object.fromEntries(header.map((h, i) => [h, (cells[i] ?? '').trim()]));
  });
}

const coord = (v) => String(Math.round(Number(v) * 1000) / 1000);

/**
 * A filter that drops a place when a bigger one of the same name and state lies within
 * 15 km (a city and its "balance", say). Same-named places farther apart are both kept.
 */
function firstOfNeighbours() {
  const kept = new Map();
  return (p) => {
    const key = `${p.name}|${p.state}`;
    const near = (kept.get(key) ?? []).some((q) => Math.hypot(p.lat - q.lat, (p.lon - q.lon) * Math.cos((p.lat * Math.PI) / 180)) * 111.32 < 15);
    if (near) return false;
    kept.set(key, [...(kept.get(key) ?? []), { lat: Number(p.lat), lon: Number(p.lon) }]);
    return true;
  };
}

/** The name people use for a gazetteer place, e.g. "Abbeville city" → "Abbeville". */
export function placeName(name, lsad) {
  let n = name.replace(/ \(balance\)$/, '').replace(KIND, '');
  if (CONSOLIDATED.has(lsad)) n = n.split(/[-/,]/)[0].trim();
  if (n === 'Urban Honolulu') n = 'Honolulu';
  return n;
}

export function buildPlaces({ placesFile, zctaFile, outDir, log = () => {} }) {
  const places = readGazetteer(placesFile)
    .filter((r) => r.USPS && r.NAME && Number.isFinite(Number(r.INTPTLAT)) && Number.isFinite(Number(r.INTPTLONG)))
    .map((r) => ({ name: placeName(r.NAME, r.LSAD), state: r.USPS, lat: coord(r.INTPTLAT), lon: coord(r.INTPTLONG), area: Number(r.ALAND) || 0 }))
    .sort((a, b) => b.area - a.area || (a.name < b.name ? -1 : 1))
    .filter(firstOfNeighbours());
  const zips = readGazetteer(zctaFile)
    .filter((r) => /^\d{5}$/.test(r.GEOID) && Number.isFinite(Number(r.INTPTLAT)) && Number.isFinite(Number(r.INTPTLONG)))
    .map((r) => ({ zip: r.GEOID, lat: coord(r.INTPTLAT), lon: coord(r.INTPTLONG) }))
    .sort((a, b) => (a.zip < b.zip ? -1 : 1));

  mkdirSync(outDir, { recursive: true });
  const source = (file) => `from the Census Bureau's gazetteer file ${basename(file)} (public domain)`;
  writeFileSync(
    join(outDir, 'us-places.tsv'),
    [
      `# US places ${source(placesFile)}: name, state, latitude, longitude, land area in km²; largest first.`,
      ...places.map((p) => `${p.name}\t${p.state}\t${p.lat}\t${p.lon}\t${Math.round(p.area / 1e5) / 10}`),
      '',
    ].join('\n'),
  );
  writeFileSync(
    join(outDir, 'us-zips.tsv'),
    [`# US ZIP code areas (ZCTAs) ${source(zctaFile)}: ZIP code, latitude, longitude.`, ...zips.map((z) => `${z.zip}\t${z.lat}\t${z.lon}`), ''].join('\n'),
  );
  log(`${places.length.toLocaleString('en-US')} places and ${zips.length.toLocaleString('en-US')} ZIP codes`);
  return { places: places.length, zips: zips.length };
}

// ---- command line -----------------------------------------------------------------------

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [placesFile, zctaFile, outDir] = process.argv.slice(2);
  if (!placesFile || !zctaFile || !outDir) {
    console.error('Usage: node scripts/build-places.mjs <places gazetteer .txt> <ZCTA gazetteer .txt> <out dir>');
    process.exit(2);
  }
  buildPlaces({ placesFile, zctaFile, outDir, log: (s) => console.log(s) });
}
