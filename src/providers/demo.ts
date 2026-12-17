/**
 * Simulated towers so the app works without an API key. Generation is deterministic per
 * ~2 km grid square, so panning around always shows the same fictional network. Carriers
 * use the ITU test-network code MCC 001 and fictional names; nothing here is real.
 */
import type { Cell, LatLon, LoadResult, Tech, Tower } from '../types';
import { destination, distanceM } from '../lib/geo';
import { lteBandFreq, nrBandFreq } from '../lib/bands';
import { estimateRangeM } from '../lib/propagation';
import { carrierFor, DEMO_MCC } from '../lib/operators';
import { compareCells } from '../lib/towers';

const GRID_M = 2000;
const M_PER_DEG_LAT = 111_320;

interface Layer {
  tech: Tech;
  band: number | string;
  bw: number;
  /** Probability that a site of this carrier carries the layer. */
  p: number;
}

const PROFILES: Record<number, Layer[]> = {
  1: [
    { tech: 'LTE', band: 12, bw: 10, p: 0.9 },
    { tech: 'LTE', band: 2, bw: 20, p: 0.8 },
    { tech: 'LTE', band: 66, bw: 20, p: 0.85 },
    { tech: 'NR', band: 77, bw: 100, p: 0.5 },
    { tech: 'NR', band: 5, bw: 10, p: 0.35 },
  ],
  2: [
    { tech: 'LTE', band: 13, bw: 10, p: 0.9 },
    { tech: 'LTE', band: 66, bw: 15, p: 0.75 },
    { tech: 'LTE', band: 2, bw: 15, p: 0.7 },
    { tech: 'NR', band: 77, bw: 60, p: 0.55 },
    { tech: 'UMTS', band: 5, bw: 5, p: 0.2 },
  ],
  3: [
    { tech: 'NR', band: 71, bw: 20, p: 0.85 },
    { tech: 'LTE', band: 71, bw: 5, p: 0.7 },
    { tech: 'LTE', band: 2, bw: 15, p: 0.7 },
    { tech: 'LTE', band: 66, bw: 20, p: 0.8 },
    { tech: 'NR', band: 41, bw: 100, p: 0.6 },
    { tech: 'GSM', band: 1900, bw: 0.2, p: 0.25 },
  ],
  4: [
    { tech: 'GSM', band: 900, bw: 0.2, p: 0.5 },
    { tech: 'UMTS', band: 1, bw: 5, p: 0.6 },
    { tech: 'LTE', band: 3, bw: 20, p: 0.8 },
    { tech: 'LTE', band: 20, bw: 10, p: 0.7 },
    { tech: 'NR', band: 78, bw: 80, p: 0.45 },
    { tech: 'NR', band: 28, bw: 10, p: 0.4 },
  ],
};

const SMALL_CELL_LAYERS: Layer[] = [
  { tech: 'NR', band: 260, bw: 400, p: 1 },
  { tech: 'NR', band: 261, bw: 400, p: 1 },
  { tech: 'LTE', band: 46, bw: 20, p: 1 },
  { tech: 'NR', band: 41, bw: 100, p: 1 },
];

const UMTS_FREQ: Record<number, number> = { 1: 2140, 2: 1960, 5: 881 };

/** Small, fast, seedable PRNG (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2(i: number, j: number): number {
  let h = Math.imul(i, 0x27d4eb2d) ^ Math.imul(j, 0x165667b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  return (h ^ (h >>> 13)) >>> 0;
}

function freqOf(l: Layer): number {
  if (l.tech === 'LTE') return lteBandFreq(Number(l.band)) ?? 1900;
  if (l.tech === 'NR') return nrBandFreq(Number(l.band)) ?? 2500;
  if (l.tech === 'UMTS') return UMTS_FREQ[Number(l.band)] ?? 2100;
  return Number(l.band) === 900 ? 942 : 1960;
}

function bandLabel(l: Layer): string {
  if (l.tech === 'LTE') return `B${l.band}`;
  if (l.tech === 'NR') return `n${l.band}`;
  if (l.tech === 'UMTS') return `UMTS B${l.band}`;
  return `GSM ${l.band}`;
}

function shuffle<T>(r: () => number, arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function pick<T>(r: () => number, arr: T[]): T {
  return arr[Math.floor(r() * arr.length)];
}

function weighted(r: () => number, weights: number[]): number {
  const x = r() * weights.reduce((a, b) => a + b, 0);
  let acc = 0;
  for (let i = 0; i < weights.length; i++) {
    acc += weights[i];
    if (x < acc) return i;
  }
  return weights.length - 1;
}

function makeCells(
  r: () => number,
  towerId: string,
  mnc: number,
  layers: Layer[],
  azimuths: (number | null)[],
  heightM: number,
  area: number,
  smallCell: boolean,
): Cell[] {
  const { carrier, carrierKey } = carrierFor(DEMO_MCC, mnc);
  const siteId = 100_000 + Math.floor(r() * 800_000);
  const cells: Cell[] = [];
  layers.forEach((l, li) => {
    const f = freqOf(l);
    azimuths.forEach((az, si) => {
      const local = li * 10 + si + 1;
      const cid =
        l.tech === 'LTE'
          ? siteId * 256 + local
          : l.tech === 'NR'
            ? siteId * 4096 + local
            : l.tech === 'UMTS'
              ? (siteId % 4096) * 65536 + (siteId % 6000) * 10 + si + 1
              : (siteId % 6000) * 10 + si + 1;
      const range = estimateRangeM(l.tech, f, smallCell ? 'urban' : 'suburban') * (0.75 + r() * 0.5);
      cells.push({
        id: `${towerId}:${mnc}:${l.tech}:${bandLabel(l)}:${si}`,
        towerId,
        tech: l.tech,
        mcc: DEMO_MCC,
        mnc,
        carrier,
        carrierKey,
        area,
        cid,
        siteId: l.tech === 'LTE' || l.tech === 'NR' ? siteId : undefined,
        sector: l.tech === 'LTE' || l.tech === 'NR' ? local : undefined,
        pci: Math.floor(r() * (l.tech === 'NR' ? 1008 : 504)),
        azimuth: az,
        beamwidth: az === null ? undefined : smallCell ? 90 : pick(r, [60, 65, 65, 65, 90]),
        rangeM: Math.round(range),
        band: bandLabel(l),
        freqMHz: f,
        bandwidthMHz: l.bw,
        heightM,
        tiltDeg: smallCell ? 0 : Math.round(2 + r() * 6),
        samples: Math.floor(5 + r() * 400),
      });
    });
  });
  return cells;
}

function generateSquare(i: number, j: number, lonStep: number): Tower[] {
  const r = rng(hash2(i, j));
  const south = i * (GRID_M / M_PER_DEG_LAT);
  const west = j * lonStep;
  const latStep = GRID_M / M_PER_DEG_LAT;
  const towers: Tower[] = [];
  const area = 1000 + (Math.floor(i / 4) & 0xff) * 64 + (Math.floor(j / 4) & 0x3f);

  const macroCount = weighted(r, [15, 45, 30, 10]);
  for (let k = 0; k < macroCount; k++) {
    const pos = { lat: south + r() * latStep, lon: west + r() * lonStep };
    const id = `demo:${i}:${j}:${k}`;
    const heightM = Math.round(20 + r() * 35);
    const carrierCount = 1 + weighted(r, [40, 35, 20, 5]);
    const mncs = shuffle(r, [1, 2, 3, 4]).slice(0, carrierCount);
    const cells: Cell[] = [];
    for (const mnc of mncs) {
      const sectorCount = weighted(r, [5, 10, 85]) + 1; // 1 (omni), 2 or 3 sectors
      const offset = Math.floor(r() * 120);
      const azimuths: (number | null)[] =
        sectorCount === 1 ? [null] : sectorCount === 2 ? [offset, offset + 180] : [offset, offset + 120, offset + 240];
      const layers = PROFILES[mnc].filter((l) => r() < l.p);
      if (layers.length === 0) layers.push(PROFILES[mnc][0]);
      const antH = Math.max(10, heightM - Math.floor(r() * 6));
      cells.push(...makeCells(r, id, mnc, layers, azimuths, antH, area, false));
    }
    cells.sort(compareCells);
    towers.push({
      id,
      source: 'demo',
      name: `Demo site ${(Math.abs(i * 7919 + j * 104729 + k) % 9000) + 1000}`,
      ...pos,
      heightM,
      positionEstimated: false,
      cells,
    });
  }

  if (r() < 0.18) {
    const pos = { lat: south + r() * latStep, lon: west + r() * lonStep };
    const id = `demo:${i}:${j}:s`;
    const mnc = 1 + Math.floor(r() * 4);
    const layer = pick(r, SMALL_CELL_LAYERS);
    const az = r() < 0.5 ? [null] : [Math.floor(r() * 360)];
    towers.push({
      id,
      source: 'demo',
      name: `Demo small cell ${(Math.abs(i * 31 + j * 17) % 900) + 100}`,
      ...pos,
      heightM: 10,
      positionEstimated: false,
      cells: makeCells(r, id, mnc, [layer], az, 9, area, true),
    });
  }
  return towers;
}

export function loadDemo(center: LatLon, radiusM: number): LoadResult {
  const latStep = GRID_M / M_PER_DEG_LAT;
  const dLat = radiusM / M_PER_DEG_LAT;
  const i0 = Math.floor((center.lat - dLat) / latStep);
  const i1 = Math.floor((center.lat + dLat) / latStep);
  const towers: Tower[] = [];
  for (let i = i0; i <= i1; i++) {
    const rowLat = (i + 0.5) * latStep;
    const lonStep = GRID_M / (M_PER_DEG_LAT * Math.max(0.05, Math.cos((rowLat * Math.PI) / 180)));
    const dLon = radiusM / (M_PER_DEG_LAT * Math.max(0.05, Math.cos((center.lat * Math.PI) / 180)));
    const j0 = Math.floor((center.lon - dLon) / lonStep);
    const j1 = Math.floor((center.lon + dLon) / lonStep);
    for (let j = j0; j <= j1; j++) {
      for (const t of generateSquare(i, j, lonStep)) {
        if (distanceM(center, t) <= radiusM) towers.push(t);
      }
    }
  }
  // Guarantee something to look at right next to the observer.
  if (!towers.some((t) => distanceM(center, t) < Math.min(radiusM, 1500))) {
    const r = rng(hash2(Math.round(center.lat * 1000), Math.round(center.lon * 1000)));
    const pos = destination(center, Math.floor(r() * 360), 600 + r() * 600);
    const id = `demo:near:${Math.round(center.lat * 1000)}:${Math.round(center.lon * 1000)}`;
    const cells = [
      ...makeCells(r, id, 1, PROFILES[1].slice(0, 4), [30, 150, 270], 32, 999, false),
      ...makeCells(r, id, 3, PROFILES[3].slice(0, 5), [10, 130, 250], 28, 999, false),
    ].sort(compareCells);
    towers.push({ id, source: 'demo', name: 'Demo site 0001', ...pos, heightM: 35, positionEstimated: false, cells });
  }
  return {
    towers,
    notes: ['Demo data: simulated towers and fictional carriers, not a real network.'],
  };
}
