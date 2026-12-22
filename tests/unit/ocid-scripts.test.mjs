// Tests for the daily-data scripts (plain JS: they run in Node during the GitHub workflow).
import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildTiles, convertRow, columnIndex, TILE_DEG } from '../../scripts/build-ocid-tiles.mjs';
import { cleanMessage, downloadAll } from '../../scripts/download-ocid.mjs';
import { dailyTiles, parsePackedCells, parseTileCsv } from '../../src/providers/daily';
import { packKeyOf, tileLines } from '../../src/lib/packs';

const dirs = [];
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), 'ocid-test-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true });
});

const HEADER = 'radio,mcc,net,area,cell,unit,lon,lat,range,samples,changeable,created,updated,averageSignal';
// Denver (two cells of one AT&T site), Boulder (Verizon), and rows the builder must drop.
const ROWS = [
  'LTE,310,410,12345,25600257,101,-104.9903123,39.7392456,1200,40,1,1500000000,1765000000,0',
  'LTE,310,410,12345,25600258,0,-104.9853,39.7412,900,12,1,1500000000,1764000000,0',
  'LTE,311,480,7700,33554689,,-105.2705,40.0150,2000,7,1,1500000000,1763000000,0',
  'NBIOT,310,410,12345,999,0,-104.99,39.74,0,1,1,1500000000,1765000000,0',
  'LTE,310,410,1,2,0,0,0,0,1,1,1500000000,1765000000,0',
  'LTE,310,410,1,3,0,-200,39,0,1,1,1500000000,1765000000,0',
  'LTE,310,410,1,,0,-104.9,39.7,0,1,1,1500000000,1765000000,0',
];

describe('build-ocid-tiles', () => {
  it('reads export rows with or without a header', () => {
    const idx = columnIndex(null);
    const r = convertRow(ROWS[0].split(','), idx);
    expect(r).toMatchObject({ row: Math.floor(39.7392456 / TILE_DEG), col: Math.floor(-104.9903123 / TILE_DEG), mcc: 310 });
    expect(r.line).toBe('LTE,310,410,12345,25600257,101,-104.99031,39.73925,1200,40,1765000000');
    expect(columnIndex(HEADER.split(','))).toEqual(idx);
    expect(convertRow(ROWS[3].split(','), idx)).toBeNull(); // NB-IoT
    expect(convertRow(ROWS[4].split(','), idx)).toBeNull(); // 0,0
    expect(convertRow(ROWS[5].split(','), idx)).toBeNull(); // impossible longitude
    expect(convertRow(ROWS[6].split(','), idx)).toBeNull(); // no cell id
    expect(() => columnIndex(['radio', 'mcc'])).toThrow(/Missing column/);
  });

  it('writes tiles, a manifest and a README the app can read', async () => {
    const input = tempDir();
    const out = join(tempDir(), 'ocid');
    writeFileSync(join(input, '310.csv.gz'), gzipSync(`${HEADER}\n${ROWS.filter((r) => r.includes(',310,')).join('\n')}\n`));
    writeFileSync(join(input, '310.json'), JSON.stringify({ downloaded: '2026-12-17T03:50:00.000Z' }));
    // A plain, header-less file is fine too.
    writeFileSync(join(input, '311.csv'), `${ROWS[2]}\r\n`);
    const m = await buildTiles({ inDir: input, outDir: out, label: 'United States', now: new Date('2026-12-17T04:00:00Z') });

    expect(m).toMatchObject({ format: 1, label: 'United States', tileDeg: 0.25, cells: 3, mccs: [310, 311], version: '20261217T040000Z' });
    expect(m.files).toEqual([
      { name: '310.csv.gz', rows: 6, kept: 2, downloaded: '2026-12-17T03:50:00.000Z' },
      expect.objectContaining({ name: '311.csv', rows: 1, kept: 1 }),
    ]);
    expect(m.tiles).toEqual({ '158/-420': 2, '160/-422': 1 });
    expect(m.newest).toBe(new Date(1765000000 * 1000).toISOString());
    expect(JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8'))).toEqual(m);
    expect(readFileSync(join(out, 'README.txt'), 'utf8')).toMatch(/OpenCelliD.*CC BY-SA 4\.0[\s\S]*Changes:/);

    const text = gunzipSync(readFileSync(join(out, 't', '158', '-420.csv.gz'))).toString();
    const cells = parseTileCsv(text);
    expect(cells).toHaveLength(2);
    expect(cells[0]).toMatchObject({ tech: 'LTE', mcc: 310, mnc: 410, area: 12345, cid: 25600257, pci: 101, rangeM: 1200, samples: 40 });
    expect(cells[1].pci).toBeUndefined(); // PCI 0 is treated as unknown, as for the API
    // The app finds the tile from the manifest.
    expect(dailyTiles(m, { lat: 39.74, lon: -104.99 }, 5000).map((t) => t.key)).toEqual(['158/-420']);

    // The packs hold the same cells, for keeping them all on a phone.
    expect(Object.keys(m.packs.files).sort()).toEqual(['7/-21', '8/-22']);
    const [hash, bytes] = m.packs.files[packKeyOf('158/-420', m.packs.side)];
    const pack = readFileSync(join(out, 'p', '7', `-21.${hash}.gz`));
    expect(pack).toHaveLength(bytes);
    const packed = parsePackedCells(tileLines(gunzipSync(pack).toString(), '158/-420'), 158, -420, m.tileDeg);
    expect(packed.map((c) => ({ ...c, updated: undefined }))).toEqual(cells.map((c) => ({ ...c, updated: undefined })));
  });

  it('replaces the previous output and refuses an empty input folder', async () => {
    const out = join(tempDir(), 'ocid');
    mkdirSync(join(out, 't', '1'), { recursive: true });
    writeFileSync(join(out, 't', '1', '2.csv.gz'), 'stale');
    const input = tempDir();
    writeFileSync(join(input, '311.csv'), `${ROWS[2]}\n`);
    await buildTiles({ inDir: input, outDir: out });
    expect(existsSync(join(out, 't', '1', '2.csv.gz'))).toBe(false);
    await expect(buildTiles({ inDir: tempDir(), outDir: out })).rejects.toThrow(/No .csv/);
  });
});

/** A fake fetch answering each MCC file with the next queued response. */
function fakeFetch(answers) {
  const calls = [];
  const fn = async (url) => {
    calls.push(String(url));
    const mcc = String(url).match(/file=(\d+)\.csv\.gz/)[1];
    const next = answers[mcc].shift();
    if (next instanceof Error) throw next;
    return new Response(next.body, { status: next.status ?? 200 });
  };
  fn.calls = calls;
  return fn;
}

const gzFile = (lines) => gzipSync(`${lines.join('\n')}\n`);

describe('download-ocid', () => {
  it('saves each file with a note of when it was downloaded', async () => {
    const dir = tempDir();
    const fetchImpl = fakeFetch({ 310: [{ body: gzFile(ROWS.slice(0, 2)) }], 311: [{ body: gzFile([ROWS[2]]) }] });
    const r = await downloadAll({ token: 'secret', mccs: ['310', '311'], dir, fetchImpl });
    expect(r.map((x) => [x.mcc, x.ok, x.rows])).toEqual([
      ['310', true, 2],
      ['311', true, 1],
    ]);
    expect(fetchImpl.calls[0]).toBe('https://opencellid.org/ocid/downloads?token=secret&type=mcc&file=310.csv.gz');
    expect(gunzipSync(readFileSync(join(dir, '310.csv.gz'))).toString()).toContain('25600257');
    expect(JSON.parse(readFileSync(join(dir, '310.json'), 'utf8'))).toMatchObject({ rows: 2 });
  });

  it('stops at a refused token and keeps the previous files', async () => {
    const dir = tempDir();
    writeFileSync(join(dir, '310.csv.gz'), gzFile(['old']));
    const refused = { body: JSON.stringify({ status: 'error', message: 'INVALID_TOKEN' }) };
    const fetchImpl = fakeFetch({ 310: [refused], 311: [refused] });
    const r = await downloadAll({ token: 'bad', mccs: ['310', '311'], dir, fetchImpl });
    expect(r).toEqual([{ mcc: '310', ok: false, fatal: true, error: 'OpenCelliD answered "INVALID_TOKEN"' }]);
    expect(fetchImpl.calls).toHaveLength(1);
    expect(gunzipSync(readFileSync(join(dir, '310.csv.gz'))).toString()).toBe('old\n');
  });

  it('retries a failed transfer once, and skips a file OpenCelliD does not have', async () => {
    const dir = tempDir();
    const fetchImpl = fakeFetch({
      310: [new TypeError('fetch failed'), { body: gzFile([ROWS[0]]) }],
      316: [{ body: JSON.stringify({ status: 'error', message: 'FILE_NOT_FOUND' }) }],
      311: [{ status: 503, body: 'busy' }, { body: gzipSync('x').subarray(0, 12) }],
    });
    const r = await downloadAll({ token: 't', mccs: ['310', '316', '311'], dir, fetchImpl, retryDelayMs: 0 });
    expect(r.map((x) => [x.mcc, x.ok, x.error ?? ''])).toEqual([
      ['310', true, ''],
      ['316', false, 'OpenCelliD answered "FILE_NOT_FOUND"'],
      ['311', false, 'the file was cut short'],
    ]);
    expect(fetchImpl.calls).toHaveLength(5);
    expect(existsSync(join(dir, '311.csv.gz'))).toBe(false);
    expect(existsSync(join(dir, '.311.csv.gz.part'))).toBe(false);
  });

  it('needs a token, and keeps messages safe to print', async () => {
    await expect(downloadAll({ token: '', mccs: ['310'], dir: tempDir() })).rejects.toThrow(/OPENCELLID_KEY/);
    expect(cleanMessage('bad\n::error::x <b>"y"</b>')).toBe('bad :error:x b y /b');
  });
});
