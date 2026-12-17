/**
 * A stand-in for OpenCelliD's getInArea endpoint, shared by the unit and browser tests.
 * It honours BBOX, radio, mcc, mnc, limit and offset like the real API.
 */
export interface FakeCell {
  lat: number;
  lon: number;
  mcc: number;
  mnc: number;
  lac: number;
  cellid: number;
  radio: string;
  range: number;
  samples: number;
}

/** Alternate rows of map squares are busy (more than 50 cells per technology). */
export const isBusy = (south: number) => Math.round(south / 0.017) % 2 === 0;

/** A square's cells in a scrambled but fixed order, like the API's. */
export function squareCells(bbox: number[]): FakeCell[] {
  const [s, w, n, e] = bbox;
  const f = isBusy(s) ? 1 : 0.2;
  const base = (Math.round(s * 1000) * 100_000 + Math.round(-w * 1000)) * 1000;
  const cells: FakeCell[] = [];
  let i = 0;
  const add = (radio: string, mcc: number, mnc: number, count: number) => {
    for (let k = 0; k < Math.round(count * f); k++, i++) {
      cells.push({
        lat: s + ((n - s) * ((i * 37) % 97)) / 97,
        lon: w + ((e - w) * ((i * 53) % 89)) / 89,
        mcc,
        mnc,
        lac: 7,
        cellid: base + i,
        radio,
        range: 800,
        samples: 3,
      });
    }
  };
  add('LTE', 310, 410, 40); // AT&T
  add('UMTS', 310, 410, 10);
  add('LTE', 311, 480, 40); // Verizon
  add('LTE', 311, 481, 5); // Verizon, a second code
  add('LTE', 310, 260, 60); // T-Mobile
  add('NR', 310, 260, 20);
  add('GSM', 310, 260, 20);
  add('CDMA', 310, 410, 10); // CDMA: 410 here is a system ID, not AT&T
  add('NBIOT', 310, 410, 5);
  return cells.sort((a, b) => ((a.cellid * 7919) % 1009) - ((b.cellid * 7919) % 1009));
}

/** The JSON body getInArea would return for `url`. */
export function fakeGetInArea(url: string): { cells: FakeCell[] } {
  const u = new URL(url);
  const p = (k: string) => u.searchParams.get(k);
  let cells = squareCells(p('BBOX')!.split(',').map(Number));
  if (p('radio')) cells = cells.filter((c) => c.radio === p('radio'));
  if (p('mcc')) cells = cells.filter((c) => c.mcc === Number(p('mcc')) && c.mnc === Number(p('mnc')));
  const offset = Number(p('offset') ?? 0);
  return { cells: cells.slice(offset, offset + Number(p('limit') ?? 50)) };
}
