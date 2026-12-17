import type { Generation, Tech } from '../types';

export function generationOf(tech: Tech): Generation {
  switch (tech) {
    case 'GSM':
      return '2G';
    case 'CDMA':
    case 'UMTS':
      return '3G';
    case 'LTE':
      return '4G';
    case 'NR':
      return '5G';
  }
}

export const GENERATION_LABEL: Record<Generation, string> = {
  '2G': '2G',
  '3G': '3G',
  '4G': 'LTE',
  '5G': '5G',
};

/**
 * LTE E-UTRA downlink bands (3GPP TS 36.101 table 5.7.3-1):
 * [band, F_DL_low MHz, N_Offs-DL, first EARFCN, last EARFCN].
 */
const LTE_BANDS: [number, number, number, number, number][] = [
  [1, 2110, 0, 0, 599],
  [2, 1930, 600, 600, 1199],
  [3, 1805, 1200, 1200, 1949],
  [4, 2110, 1950, 1950, 2399],
  [5, 869, 2400, 2400, 2649],
  [7, 2620, 2750, 2750, 3449],
  [8, 925, 3450, 3450, 3799],
  [11, 1475.9, 4750, 4750, 4949],
  [12, 729, 5010, 5010, 5179],
  [13, 746, 5180, 5180, 5279],
  [14, 758, 5280, 5280, 5379],
  [17, 734, 5730, 5730, 5849],
  [18, 860, 5850, 5850, 5999],
  [19, 875, 6000, 6000, 6149],
  [20, 791, 6150, 6150, 6449],
  [21, 1495.9, 6450, 6450, 6599],
  [25, 1930, 8040, 8040, 8689],
  [26, 859, 8690, 8690, 9039],
  [28, 758, 9210, 9210, 9659],
  [29, 717, 9660, 9660, 9769],
  [30, 2350, 9770, 9770, 9869],
  [32, 1452, 9920, 9920, 10359],
  [38, 2570, 37750, 37750, 38249],
  [39, 1880, 38250, 38250, 38649],
  [40, 2300, 38650, 38650, 39649],
  [41, 2496, 39650, 39650, 41589],
  [42, 3400, 41590, 41590, 43589],
  [43, 3600, 43590, 43590, 45589],
  [46, 5150, 46790, 46790, 54539],
  [48, 3550, 55240, 55240, 56739],
  [66, 2110, 66436, 66436, 67335],
  [71, 617, 68586, 68586, 68935],
];

/** NR downlink bands (3GPP TS 38.104): [band, F_DL_low MHz, F_DL_high MHz]. */
const NR_BANDS: [number, number, number][] = [
  [1, 2110, 2170],
  [2, 1930, 1990],
  [3, 1805, 1880],
  [5, 869, 894],
  [7, 2620, 2690],
  [8, 925, 960],
  [12, 729, 746],
  [13, 746, 756],
  [14, 758, 768],
  [20, 791, 821],
  [25, 1930, 1995],
  [26, 859, 894],
  [28, 758, 803],
  [29, 717, 728],
  [30, 2350, 2360],
  [38, 2570, 2620],
  [40, 2300, 2400],
  [41, 2496, 2690],
  [48, 3550, 3700],
  [66, 2110, 2200],
  [70, 1995, 2020],
  [71, 617, 652],
  [75, 1432, 1517],
  [77, 3300, 4200],
  [78, 3300, 3800],
  [79, 4400, 5000],
  [257, 26500, 29500],
  [258, 24250, 27500],
  [260, 37000, 40000],
  [261, 27500, 28350],
  [262, 47200, 48200],
];

/** Typical centre frequency for an LTE band, MHz. */
export function lteBandFreq(band: number): number | undefined {
  const b = LTE_BANDS.find((r) => r[0] === band);
  if (!b) return undefined;
  return b[1] + ((b[4] - b[3]) / 2) * 0.1;
}

/** Typical centre frequency for an NR band, MHz. */
export function nrBandFreq(band: number): number | undefined {
  const b = NR_BANDS.find((r) => r[0] === band);
  return b ? (b[1] + b[2]) / 2 : undefined;
}

/** EARFCN → { band, downlink MHz }. */
export function earfcnInfo(earfcn: number): { band: number; freqMHz: number } | null {
  for (const [band, fLow, nOffs, first, last] of LTE_BANDS) {
    if (earfcn >= first && earfcn <= last) {
      return { band, freqMHz: Math.round((fLow + 0.1 * (earfcn - nOffs)) * 10) / 10 };
    }
  }
  return null;
}

/** NR-ARFCN → frequency in MHz using the global frequency raster (TS 38.104 §5.4.2.1). */
export function nrarfcnToFreq(n: number): number | null {
  if (n < 0) return null;
  if (n < 600_000) return (n * 5) / 1000;
  if (n < 2_016_667) return 3000 + ((n - 600_000) * 15) / 1000;
  if (n <= 3_279_165) return 24250.08 + ((n - 2_016_667) * 60) / 1000;
  return null;
}

/** Whether an MCC belongs to North America (used to break band-overlap ties). */
export function isNorthAmerica(mcc?: number): boolean {
  return mcc !== undefined && ((mcc >= 310 && mcc <= 316) || mcc === 302 || mcc === 334);
}

// When NR bands overlap, prefer the one most commonly deployed.
const NR_PREF_NA = [71, 41, 77, 48, 260, 261, 258, 25, 66, 2, 5, 70, 12, 14, 29, 30, 13, 26, 1, 3, 7, 8, 20, 28, 38, 40, 75, 78, 79, 257, 262];
const NR_PREF_ROW = [78, 28, 1, 3, 7, 8, 20, 38, 40, 41, 77, 79, 258, 257, 261, 260, 75, 5, 2, 25, 66, 71, 12, 14, 13, 26, 29, 30, 48, 70, 262];

/** NR-ARFCN → { band, freq }. Overlapping bands are resolved by regional preference. */
export function nrarfcnInfo(n: number, mcc?: number): { band: number; freqMHz: number } | null {
  const f = nrarfcnToFreq(n);
  if (f === null) return null;
  const candidates = NR_BANDS.filter(([, lo, hi]) => f >= lo && f <= hi).map((b) => b[0]);
  if (candidates.length === 0) return null;
  const pref = isNorthAmerica(mcc) ? NR_PREF_NA : NR_PREF_ROW;
  candidates.sort((a, b) => idx(pref, a) - idx(pref, b));
  return { band: candidates[0], freqMHz: Math.round(f * 100) / 100 };
}

function idx(arr: number[], v: number): number {
  const i = arr.indexOf(v);
  return i === -1 ? 999 : i;
}

/** UARFCN (UMTS downlink) → { band, freq }. Covers the common bands I, II, III, IV, V, VIII. */
export function uarfcnInfo(u: number): { band: number; freqMHz: number } | null {
  const r = (f: number) => Math.round(f * 10) / 10;
  if (u >= 10562 && u <= 10838) return { band: 1, freqMHz: r(u / 5) };
  if (u >= 9662 && u <= 9938) return { band: 2, freqMHz: r(u / 5) };
  if (u >= 412 && u <= 687 && (u - 412) % 25 === 0) return { band: 2, freqMHz: r(u / 5 + 1850.1) };
  if (u >= 1162 && u <= 1513) return { band: 3, freqMHz: r(u / 5 + 1575) };
  if (u >= 1537 && u <= 1738) return { band: 4, freqMHz: r(u / 5 + 1805) };
  if (u >= 1887 && u <= 2087 && (u - 1887) % 25 === 0) return { band: 4, freqMHz: r(u / 5 + 1735.1) };
  if (u >= 4357 && u <= 4458) return { band: 5, freqMHz: r(u / 5) };
  if ([1007, 1012, 1032, 1037, 1062, 1087].includes(u)) return { band: 5, freqMHz: r(u / 5 + 670.1) };
  if (u >= 2937 && u <= 3088) return { band: 8, freqMHz: r(u / 5 + 340) };
  return null;
}

/** GSM ARFCN → { band label, downlink MHz }. PCS/DCS overlap resolved by region. */
export function gsmArfcnInfo(n: number, mcc?: number): { band: string; freqMHz: number } | null {
  const r = (f: number) => Math.round(f * 10) / 10;
  if (n >= 128 && n <= 251) return { band: '850', freqMHz: r(869.2 + 0.2 * (n - 128)) };
  if (n >= 0 && n <= 124) return { band: '900', freqMHz: r(935 + 0.2 * n) };
  if (n >= 975 && n <= 1023) return { band: '900', freqMHz: r(935 + 0.2 * (n - 1024)) };
  if (n >= 512 && n <= 810 && isNorthAmerica(mcc)) return { band: '1900', freqMHz: r(1930.2 + 0.2 * (n - 512)) };
  if (n >= 512 && n <= 885) return { band: '1800', freqMHz: r(1805.2 + 0.2 * (n - 512)) };
  return null;
}

/**
 * Resolves band label and frequency for a cell from whatever is known: an explicit band
 * (e.g. "12", "B12", "n71", "1900"), an ARFCN, or a frequency.
 */
export function resolveBand(
  tech: Tech,
  opts: { band?: string | number; arfcn?: number; freqMHz?: number; mcc?: number },
): { band?: string; freqMHz?: number } {
  const raw = opts.band === undefined || opts.band === null ? '' : String(opts.band).trim();
  if (raw) {
    const num = Number(raw.replace(/^(b|band|n)\s*/i, ''));
    if (tech === 'LTE' && Number.isFinite(num)) {
      return { band: `B${num}`, freqMHz: opts.freqMHz ?? lteBandFreq(num) };
    }
    if (tech === 'NR' && Number.isFinite(num)) {
      return { band: `n${num}`, freqMHz: opts.freqMHz ?? nrBandFreq(num) };
    }
    if (tech === 'UMTS' && Number.isFinite(num)) {
      return num < 100
        ? { band: `UMTS B${num}`, freqMHz: opts.freqMHz ?? UMTS_BAND_FREQ[num] }
        : { band: `UMTS ${num}`, freqMHz: opts.freqMHz ?? num };
    }
    if ((tech === 'GSM' || tech === 'CDMA') && Number.isFinite(num)) {
      return { band: `${tech} ${num}`, freqMHz: opts.freqMHz ?? (num > 100 ? num : undefined) };
    }
    return { band: raw, freqMHz: opts.freqMHz };
  }
  if (opts.arfcn !== undefined && Number.isFinite(opts.arfcn)) {
    const a = opts.arfcn;
    if (tech === 'LTE') {
      const i = earfcnInfo(a);
      if (i) return { band: `B${i.band}`, freqMHz: i.freqMHz };
    } else if (tech === 'NR') {
      const i = nrarfcnInfo(a, opts.mcc);
      if (i) return { band: `n${i.band}`, freqMHz: i.freqMHz };
    } else if (tech === 'UMTS') {
      const i = uarfcnInfo(a);
      if (i) return { band: `UMTS B${i.band}`, freqMHz: i.freqMHz };
    } else if (tech === 'GSM') {
      const i = gsmArfcnInfo(a, opts.mcc);
      if (i) return { band: `GSM ${i.band}`, freqMHz: i.freqMHz };
    }
  }
  if (opts.freqMHz !== undefined && Number.isFinite(opts.freqMHz)) {
    return { band: bandFromFreq(tech, opts.freqMHz, opts.mcc), freqMHz: opts.freqMHz };
  }
  return {};
}

const UMTS_BAND_FREQ: Record<number, number> = { 1: 2140, 2: 1960, 3: 1842, 4: 2132, 5: 881, 8: 942 };

function bandFromFreq(tech: Tech, f: number, mcc?: number): string | undefined {
  if (tech === 'LTE') {
    const b = LTE_BANDS.find(([, lo, , first, last]) => f >= lo && f <= lo + (last - first) * 0.1);
    return b ? `B${b[0]}` : undefined;
  }
  if (tech === 'NR') {
    const c = NR_BANDS.filter(([, lo, hi]) => f >= lo && f <= hi).map((b) => b[0]);
    if (!c.length) return undefined;
    const pref = isNorthAmerica(mcc) ? NR_PREF_NA : NR_PREF_ROW;
    c.sort((a, b) => idx(pref, a) - idx(pref, b));
    return `n${c[0]}`;
  }
  return undefined;
}

/** Frequency class — an ordinal bucket used for colouring and filtering. */
export type FreqClass = 'low' | 'mid' | 'upper' | 'mmwave';

export const FREQ_CLASSES: { id: FreqClass; label: string; range: string }[] = [
  { id: 'low', label: 'Low band', range: '< 1 GHz' },
  { id: 'mid', label: 'Mid band', range: '1–2.7 GHz' },
  { id: 'upper', label: 'Upper mid', range: '2.7–7.2 GHz' },
  { id: 'mmwave', label: 'mmWave', range: '> 24 GHz' },
];

export function freqClass(freqMHz?: number): FreqClass | undefined {
  if (freqMHz === undefined || !Number.isFinite(freqMHz)) return undefined;
  if (freqMHz < 1000) return 'low';
  if (freqMHz < 2700) return 'mid';
  if (freqMHz < 10000) return 'upper';
  return 'mmwave';
}

/** Short, human label for a frequency: 700 MHz, 1.9 GHz, 28 GHz. */
export function formatFreq(freqMHz?: number): string {
  if (freqMHz === undefined || !Number.isFinite(freqMHz)) return '—';
  if (freqMHz < 1000) return `${Math.round(freqMHz)} MHz`;
  const g = freqMHz / 1000;
  return `${g >= 10 ? g.toFixed(0) : g.toFixed(g * 10 === Math.round(g * 10) ? 1 : 2)} GHz`;
}

/** Sort key for band labels: GSM, UMTS, LTE (B2 < B12), then NR bands. */
export function bandSortKey(band: string): number {
  let m = band.match(/^(GSM|CDMA|UMTS)\s+B?(\d+)/);
  if (m) return (m[1] === 'UMTS' ? 1e5 : 0) + Number(m[2]);
  m = band.match(/^([Bn])(\d+)/);
  if (!m) return 1e7;
  return (m[1] === 'n' ? 3e5 : 2e5) + Number(m[2]);
}
