// Tests for the built-in US place list (public/places, from scripts/build-places.mjs) and
// the app's search over it (src/providers/places.ts). Plain JS so it can read the files.
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildPlaces, placeName } from '../../scripts/build-places.mjs';
import { findPlaces, loadPlaceIndex, nearestPlaceName, normalizeName, offlinePlaces, parsePlaceIndex, parseUsPlace, quickPlaces, resetPlaceIndex } from '../../src/providers/places';

const PUBLIC = join(import.meta.dirname, '../../public/places');
const placesTsv = readFileSync(join(PUBLIC, 'us-places.tsv'), 'utf8');
const zipsTsv = readFileSync(join(PUBLIC, 'us-zips.tsv'), 'utf8');
const idx = parsePlaceIndex(placesTsv, zipsTsv);
const labels = (list) => list.map((p) => p.label);

afterEach(() => resetPlaceIndex());

describe('the built-in list', () => {
  it('holds the US places and ZIP codes', () => {
    expect(idx.places.length).toBeGreaterThan(30_000);
    expect(idx.zips.size).toBeGreaterThan(33_000);
    expect(idx.zips.get('80401')).toEqual({ lat: expect.closeTo(39.7, 0), lon: expect.closeTo(-105.3, 0) });
    expect(placesTsv.split('\n')[0]).toMatch(/^# .*Census Bureau.*public domain/);
  });

  it('names places the way people do', () => {
    expect(placeName('Abbeville city', '25')).toBe('Abbeville');
    expect(placeName('Princeton Junction CDP', '57')).toBe('Princeton Junction');
    expect(placeName('Juneau city and borough', '53')).toBe('Juneau');
    expect(placeName('Nashville-Davidson metropolitan government (balance)', '00')).toBe('Nashville');
    expect(placeName('Louisville/Jefferson County metro government (balance)', '00')).toBe('Louisville');
    expect(placeName('Winston-Salem city', '25')).toBe('Winston-Salem');
    expect(placeName('Urban Honolulu CDP', '57')).toBe('Honolulu');
  });

  it('is built from the gazetteer files, largest place first, near-duplicates dropped', () => {
    const dir = mkdtempSync(join(tmpdir(), 'places-test-'));
    try {
      const pad = '   '; // the last column comes padded with spaces
      writeFileSync(
        join(dir, 'place.txt'),
        [
          'USPS\tGEOID\tANSICODE\tNAME\tLSAD\tFUNCSTAT\tALAND\tAWATER\tALAND_SQMI\tAWATER_SQMI\tINTPTLAT\tINTPTLONG' + pad,
          'CO\t0830835\t02410602\tGolden city\t25\tA\t25000000\t0\t9.7\t0\t39.738413\t-105.2079' + pad,
          'CO\t0800000\t00000000\tDenver city\t25\tA\t400000000\t0\t153\t0\t39.7621\t-104.8759' + pad,
          'CO\t0800001\t00000001\tGolden CDP\t57\tS\t1000\t0\t0\t0\t39.74\t-105.21' + pad,
        ].join('\n'),
      );
      writeFileSync(join(dir, 'zcta.txt'), ['GEOID\tALAND\tAWATER\tALAND_SQMI\tAWATER_SQMI\tINTPTLAT\tINTPTLONG' + pad, '80401\t1\t0\t0\t0\t39.716\t-105.234' + pad].join('\n'));
      expect(buildPlaces({ placesFile: join(dir, 'place.txt'), zctaFile: join(dir, 'zcta.txt'), outDir: join(dir, 'out') })).toEqual({ places: 2, zips: 1 });
      expect(readFileSync(join(dir, 'out', 'us-places.tsv'), 'utf8').split('\n').slice(1)).toEqual(['Denver\tCO\t39.762\t-104.876\t400', 'Golden\tCO\t39.738\t-105.208\t25', '']);
      expect(readFileSync(join(dir, 'out', 'us-zips.tsv'), 'utf8').split('\n').slice(1)).toEqual(['80401\t39.716\t-105.234', '']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('reading a query', () => {
  it.each([
    ['80401', { zip: '80401', street: false }],
    ['80401-1234', { zip: '80401', street: false }],
    ['Golden, CO', { name: 'Golden', state: 'CO', street: false }],
    ['golden co', { name: 'golden', state: 'CO', street: false }],
    ['Golden, Colorado, USA', { name: 'Golden', state: 'CO', street: false }],
    ['Golden Colorado', { name: 'golden', state: 'CO', street: false }],
    ['Golden, CO 80401', { zip: '80401', name: 'Golden', state: 'CO', street: false }],
    ['CO 80401', { zip: '80401', state: 'CO', street: false }],
    ['1 Main St, Golden, CO', { name: 'Golden', state: 'CO', street: true }],
    ['Springfield', { name: 'Springfield', street: false }],
    ['Washington', { name: 'Washington', street: false }],
    ['Paris, France', { name: 'France', street: true }],
  ])('%s', (q, want) => {
    expect(parseUsPlace(q)).toEqual(want);
  });

  it('matches names without accents, case or punctuation', () => {
    expect(normalizeName('Saint Louis')).toBe(normalizeName('St. Louis'));
    expect(normalizeName('Fort Worth')).toBe(normalizeName('Ft Worth'));
    expect(normalizeName('Cañon City')).toBe('canon city');
    expect(normalizeName("Coeur d'Alene")).toBe('coeur dalene');
  });
});

describe('finding places', () => {
  it('answers a ZIP code or "City, ST" at once, as the address search would', () => {
    expect(labels(findPlaces(idx, '80401'))).toEqual(['80401 · Golden, CO']);
    expect(labels(findPlaces(idx, 'Golden, CO'))).toEqual(['Golden, CO']);
    expect(labels(findPlaces(idx, 'golden colorado'))).toEqual(['Golden, CO']);
    expect(labels(findPlaces(idx, 'Saint Louis, MO'))).toEqual(['St. Louis, MO']);
    expect(labels(findPlaces(idx, 'Nashville TN'))).toEqual(['Nashville, TN']);
    expect(labels(findPlaces(idx, 'New York, NY'))).toEqual(['New York, NY']);
    expect(findPlaces(idx, 'Golden, CO')[0]).toMatchObject({ lat: expect.closeTo(39.74, 1), lon: expect.closeTo(-105.21, 1), local: true });
  });

  it('leaves anything else to the address search', () => {
    for (const q of ['Springfield', '1600 Pennsylvania Ave NW, Washington, DC', 'West Virginia', 'Paris, France', 'Goldn, CO']) {
      expect(findPlaces(idx, q), q).toEqual([]);
    }
  });

  it('makes its best guess when the address search cannot help', () => {
    const springfields = labels(findPlaces(idx, 'Springfield', true));
    expect(springfields).toHaveLength(6);
    expect(springfields.every((l) => l.startsWith('Springfield, '))).toBe(true);
    expect(labels(findPlaces(idx, '1000 10th St, Golden, CO 80401', true))).toEqual(['80401 · Golden, CO']);
    // 20500 is the White House's own ZIP code, with no area: the town instead.
    expect(labels(findPlaces(idx, '1600 Pennsylvania Ave NW, Washington, DC 20500', true))).toEqual(['Washington, DC']);
    expect(labels(findPlaces(idx, 'honolulu', true))).toEqual(['Honolulu, HI']);
    expect(labels(findPlaces(idx, 'Gold, CO', true))).toContain('Golden, CO');
    expect(labels(findPlaces(idx, 'Washington', true))).toContain('Washington, DC');
  });

  it('names a spot by the place it is in, not the nearest small town', async () => {
    const opts = { fetchImpl: async (url) => new Response(url.endsWith('us-places.tsv') ? placesTsv : zipsTsv), base: 'https://site.test/places/' };
    expect(await nearestPlaceName({ lat: 39.7392, lon: -104.9903 }, 25, opts)).toBe('Denver, CO'); // downtown, beside Glendale
    expect(await nearestPlaceName({ lat: 39.7555, lon: -105.2211 }, 25, opts)).toBe('Golden, CO');
    expect(await nearestPlaceName({ lat: 35, lon: -140 }, 25, opts)).toBeNull(); // the Pacific
    expect(labels(findPlaces(idx, '80202'))).toEqual(['80202 · Denver, CO']);
  });

  it('downloads the list once, and tries again after a failure', async () => {
    const calls = [];
    let fail = true;
    const fetchImpl = async (url) => {
      calls.push(url);
      if (fail) throw new TypeError('Failed to fetch');
      return new Response(url.endsWith('us-places.tsv') ? placesTsv : zipsTsv);
    };
    const opts = { base: 'https://site.test/places/', fetchImpl };
    await expect(loadPlaceIndex(opts)).rejects.toThrow('Failed to fetch');
    fail = false;
    expect(labels(await quickPlaces('Golden, CO', opts))).toEqual(['Golden, CO']);
    expect(labels(await offlinePlaces('Springfield, IL', opts))).toEqual(['Springfield, IL']);
    expect(await quickPlaces('Springfield', opts)).toEqual([]);
    expect(calls).toEqual(['https://site.test/places/us-places.tsv', 'https://site.test/places/us-zips.tsv', 'https://site.test/places/us-places.tsv', 'https://site.test/places/us-zips.tsv']);
  });
});
