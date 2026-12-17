// Builds src/data/operators.json — a compact MCC/MNC -> carrier lookup — from the
// `mcc-mnc-list` package (MIT, compiled from Wikipedia's "Mobile country code" lists).
// Run with `npm run operators` after upgrading that package.
import { createRequire } from 'node:module';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const list = require('mcc-mnc-list');
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// The country that most entries of an MCC belong to (e.g. 310 -> US), used to
// break ties when one MCC-MNC pair is listed for several territories.
const mccHome = new Map();
{
  const counts = new Map();
  for (const r of list.all()) {
    if (!r.mcc || !r.countryCode) continue;
    const m = counts.get(r.mcc) ?? new Map();
    m.set(r.countryCode, (m.get(r.countryCode) ?? 0) + 1);
    counts.set(r.mcc, m);
  }
  for (const [mcc, m] of counts) {
    mccHome.set(mcc, [...m.entries()].sort((a, b) => b[1] - a[1])[0][0]);
  }
}

// Prefer operational, national networks in the MCC's home country.
const rank = (r) =>
  (r.status === 'Operational' ? 0 : 4) +
  (r.type === 'National' ? 0 : 2) +
  (r.countryCode === mccHome.get(r.mcc) ? 0 : 1);

const best = new Map();
for (const r of list.all()) {
  if (!r.mcc || !r.mnc) continue;
  const name = (r.brand || r.operator || '').trim();
  if (!name) continue;
  const key = `${Number(r.mcc)}-${Number(r.mnc)}`;
  const prev = best.get(key);
  if (!prev || rank(r) < rank(prev)) best.set(key, r);
}

// Output: { "310-260": ["T-Mobile", "US"], ... }
const out = {};
for (const [key, r] of [...best.entries()].sort()) {
  const name = (r.brand || r.operator).replace(/\s*\[.*?\]\s*/g, '').trim();
  out[key] = [name, r.countryCode || ''];
}
const file = join(root, 'src', 'data', 'operators.json');
mkdirSync(dirname(file), { recursive: true });
writeFileSync(file, JSON.stringify(out));
console.log(`Wrote ${Object.keys(out).length} operators to ${file}`);
