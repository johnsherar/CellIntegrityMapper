// Writes <dist>/sw.js, the app's service worker (src/service-worker.js), with this build's
// version and the files it keeps so the app opens with no signal: every file of the build
// but the worker itself, source maps, and the daily and mast data (the workflow adds those
// after the build, and saved offline areas keep what they need of them).
//
// Usage: node scripts/build-sw.mjs <dist dir>      (part of `npm run build`)
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const TEMPLATE = fileURLToPath(new URL('../src/service-worker.js', import.meta.url));

/** Files under `dir`, as paths relative to it with forward slashes. */
function listFiles(dir, prefix = '') {
  return readdirSync(join(dir, prefix), { withFileTypes: true }).flatMap((d) => {
    const path = prefix ? `${prefix}/${d.name}` : d.name;
    return d.isDirectory() ? listFiles(dir, path) : [path];
  });
}

const kept = (path) => path !== 'sw.js' && !path.endsWith('.map') && !/^(ocid|osm)\//.test(path);

export function buildServiceWorker({ dist, template = readFileSync(TEMPLATE, 'utf8'), log = () => {} }) {
  if (!template.includes("'__VERSION__'") || !template.includes('__PRECACHE__')) throw new Error('The service worker template has no place for the version or file list.');
  const files = listFiles(dist).filter(kept).sort();
  if (!files.includes('index.html')) throw new Error(`${dist} has no index.html: build the app first.`);
  const hash = createHash('sha256').update(template);
  let bytes = 0;
  for (const f of files) {
    const data = readFileSync(join(dist, f));
    hash.update(`\0${f}\0`).update(data);
    bytes += data.length;
  }
  const version = hash.digest('hex').slice(0, 12);
  // Pages are asked for as the folder ("./") as well as by name.
  const precache = ['./', ...files];
  // Functions, so a "$" in a file name is not read as a replacement pattern.
  const source = template.replace("'__VERSION__'", () => JSON.stringify(version)).replace('__PRECACHE__', () => JSON.stringify(precache));
  writeFileSync(join(dist, 'sw.js'), source);
  log(`sw.js: version ${version}, keeps ${files.length} files (${(bytes / 1e6).toFixed(1)} MB)`);
  return { version, precache, bytes };
}

// ---- command line -----------------------------------------------------------------------

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [dist] = process.argv.slice(2);
  if (!dist || !statSync(dist, { throwIfNoEntry: false })?.isDirectory()) {
    console.error('Usage: node scripts/build-sw.mjs <dist dir>');
    process.exit(2);
  }
  buildServiceWorker({ dist, log: (s) => console.log(s) });
}
