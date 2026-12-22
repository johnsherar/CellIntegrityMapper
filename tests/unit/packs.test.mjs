// Packs: every tile of a data set in a few files (scripts/packs.mjs), read back by the app.
import { describe, expect, it } from 'vitest';
import { gunzipSync } from 'node:zlib';
import { encodeCells, encodeMasts, makePacks, packText } from '../../scripts/packs.mjs';
import { gunzipText, packKeyOf, packList, tileLines } from '../../src/lib/packs';
import { parsePackedCells, parseTileCsv } from '../../src/providers/daily';

const HEADER = 'radio,mcc,net,area,cell,unit,lon,lat,range,samples,updated';
// Tile 159/-420: 39.75–40° N, 105–104.75° W. Sorted as the builder sorts them.
const ROWS = [
  'GSM,310,410,,77,,-104.99999,39.75,0,1,',
  'LTE,310,410,12345,25600257,101,-104.99031,39.76925,1200,40,1765000000',
  'LTE,310,410,12345,25600258,,-104.9853,39.7612,900,12,1764000000',
  'LTE,311,480,7700,2560,3,-104.75001,39.99999,2000,7,1763000000',
  'NR,311,480,7700,68719476735,1007,-104.8,39.8,,3,1762999999',
];

describe('packed cells', () => {
  it('read back as the tile has them, but for the time of day last seen', () => {
    const lines = encodeCells(ROWS, 159, -420, 0.25);
    expect(lines.split('\n')).toHaveLength(11);
    const day = (s) => s && String(Math.floor(Number(s) / 86_400) * 86_400);
    const want = parseTileCsv(`${HEADER}\n${ROWS.join('\n')}\n`).map((c) => ({ ...c, updated: day(c.updated) }));
    expect(want).toHaveLength(5);
    expect(parsePackedCells(lines, 159, -420, 0.25)).toEqual(want);
  });

  it('leave out what repeats', () => {
    // Radio, country, network: named once, then blank while they stay the same.
    const [radio, mcc, net, area, cell] = encodeCells(ROWS.slice(1, 3), 159, -420, 0.25).split('\n');
    expect([radio, mcc, net, area, cell]).toEqual(['LTE,', '310,', '410,', '12345,', '25600257,1']);
  });

  it('are refused when damaged', () => {
    const lines = encodeCells(ROWS, 159, -420, 0.25).split('\n');
    expect(() => parsePackedCells(lines.slice(0, 10).join('\n'), 159, -420, 0.25)).toThrow('damaged');
    expect(() => parsePackedCells([...lines.slice(0, 10), '1,2'].join('\n'), 159, -420, 0.25)).toThrow('damaged');
  });
});

describe('packed masts', () => {
  it('keep their tags, with positions to the metre', () => {
    const lines = encodeMasts([
      { type: 'way', id: 9, lat: 39.7512346, lon: -104.9987654, tags: { man_made: 'tower', name: 'Line 1\nLine 2 #159/-419' } },
      { type: 'node', id: 3, lat: 39.75, lon: -105, tags: {} },
    ]);
    expect(lines).not.toContain('\n');
    expect(JSON.parse(lines)).toEqual([
      { type: 'node', id: 3, lat: 39.75, lon: -105, tags: {} },
      { type: 'way', id: 9, lat: 39.75123, lon: -104.99877, tags: { man_made: 'tower', name: 'Line 1\nLine 2 #159/-419' } },
    ]);
  });
});

describe('packs', () => {
  it('are found by the tile they hold, west of Greenwich and south of the equator too', () => {
    expect(packKeyOf('159/-420', 20)).toBe('7/-21');
    expect(packKeyOf('159/-421', 20)).toBe('7/-22');
    expect(packKeyOf('0/0', 20)).toBe('0/0');
    expect(packKeyOf('-1/19', 20)).toBe('-1/0');
  });

  it('give back single tiles', async () => {
    const text = packText([
      ['15/-420', 'a\nb'],
      ['15/-42', 'c'],
      ['15/-4', ''],
      ['16/2', 'last'],
    ]);
    expect(tileLines(text, '15/-420')).toBe('a\nb');
    expect(tileLines(text, '15/-42')).toBe('c');
    expect(tileLines(text, '15/-4')).toBe('');
    expect(tileLines(text, '16/2')).toBe('last');
    expect(tileLines(text, '5/-42')).toBeNull();
    expect(await gunzipText(new TextEncoder().encode(text))).toBe(text); // sent already unzipped
  });

  it('are named by their content, so only those that changed get a new name', () => {
    const files = new Map();
    const write = (path, data) => files.set(path, data);
    const tiles = new Map([
      ['159/-420', 'near'],
      ['158/-420', 'south of it'],
      ['159/-421', 'next door, in another pack'],
    ]);
    const a = makePacks(tiles, write);
    expect(Object.keys(a.files).sort()).toEqual(['7/-21', '7/-22']);
    expect(a.bytes).toBe([...files.values()].reduce((n, b) => n + b.length, 0));
    for (const [key, [hash, bytes]] of Object.entries(a.files)) expect(files.get(`p/${key}.${hash}.gz`)).toHaveLength(bytes);
    // South to north, west to east, whatever order they came in.
    expect(gunzipSync(files.get(`p/7/-21.${a.files['7/-21'][0]}.gz`)).toString()).toBe('pack 1\n#158/-420\nsouth of it\n#159/-420\nnear\n#end\n');

    const b = makePacks(new Map([...tiles, ['159/-421', 'changed']]), write);
    expect(b.files['7/-21']).toEqual(a.files['7/-21']);
    expect(b.files['7/-22'][0]).not.toBe(a.files['7/-22'][0]);
  });

  it('in a layout this app does not know count as none', () => {
    const packs = { format: 1, side: 20, bytes: 0, files: {} };
    expect(packList({ version: '1', tiles: {}, packs })).toBe(packs);
    expect(packList({ version: '1', tiles: {}, packs: { ...packs, format: 2 } })).toBeNull();
    expect(packList({ version: '1', tiles: {} })).toBeNull();
    expect(packList(null)).toBeNull();
  });
});
