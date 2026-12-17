/**
 * Map colours. Hues come from a validated categorical palette, assigned in fixed slot
 * order. Map marks behave like a scatter plot (any two can sit side by side), where only
 * the first three slots stay distinguishable for colour-vision deficiencies, so every
 * colour scheme uses at most three hues plus a neutral grey for "other/legacy/unknown".
 * Identity is never colour-alone: markers and legends also carry text labels.
 */
import type { Cell, ColorBy, Generation } from '../types';
import { FREQ_CLASSES, freqClass, GENERATION_LABEL, generationOf, type FreqClass } from './bands';

interface Ramp {
  slots: [string, string, string];
  other: string;
  ordinal: Record<FreqClass, string>;
  /** Sequential ramp for the signal heatmap, weak → strong. */
  sequential: string[];
}

const LIGHT: Ramp = {
  slots: ['#257de0', '#f47230', '#00b894'],
  other: '#8a8a8a',
  ordinal: { low: '#84b9f3', mid: '#338ced', upper: '#1b64be', mmwave: '#0e3d7e' },
  sequential: ['#cce3fd', '#9dc8f7', '#6aabf1', '#338ced', '#2370cd', '#1757ac', '#0e3d7e'],
};

const DARK: Ramp = {
  slots: ['#338ced', '#e76624', '#00a888'],
  other: '#9c9c9c',
  ordinal: { low: '#1757ac', mid: '#2370cd', upper: '#519ced', mmwave: '#b6d5f8' },
  sequential: ['#0f4a96', '#1b64be', '#257de0', '#338ced', '#6aabf1', '#9dc8f7', '#cce3fd'],
};

export function ramp(darkMap: boolean): Ramp {
  return darkMap ? DARK : LIGHT;
}

/** Technology → slot. LTE and 5G take the strongest hues; 2G is legacy grey. */
const GEN_SLOT: Record<Generation, number | null> = { '4G': 0, '5G': 1, '3G': 2, '2G': null };

export function generationColor(g: Generation, darkMap: boolean): string {
  const r = ramp(darkMap);
  const slot = GEN_SLOT[g];
  return slot === null ? r.other : r.slots[slot];
}

/**
 * Assigns the three most common carriers (by cell count in the loaded data) to slots
 * 1–3 and everyone else to "Other". Computed from the loaded data rather than the
 * filtered view so a filter never repaints the remaining carriers.
 */
export function carrierSlots(carrierKeysByCount: string[]): Map<string, number> {
  const m = new Map<string, number>();
  carrierKeysByCount.slice(0, 3).forEach((k, i) => m.set(k, i));
  return m;
}

export function carrierColor(key: string, slots: Map<string, number>, darkMap: boolean): string {
  const r = ramp(darkMap);
  const s = slots.get(key);
  return s === undefined ? r.other : r.slots[s];
}

export function freqClassColor(fc: FreqClass | undefined, darkMap: boolean): string {
  const r = ramp(darkMap);
  return fc ? r.ordinal[fc] : r.other;
}

export function cellColor(
  c: Cell,
  colorBy: ColorBy,
  slots: Map<string, number>,
  darkMap: boolean,
): string {
  switch (colorBy) {
    case 'tech':
      return generationColor(generationOf(c.tech), darkMap);
    case 'carrier':
      return carrierColor(c.carrierKey, slots, darkMap);
    case 'band':
      return freqClassColor(freqClass(c.freqMHz), darkMap);
  }
}

/** The legend label that goes with `cellColor` for the same cell. */
export function cellColorLabel(c: Cell, colorBy: ColorBy, slots: Map<string, number>): string {
  switch (colorBy) {
    case 'tech':
      return GENERATION_LABEL[generationOf(c.tech)];
    case 'carrier':
      return slots.has(c.carrierKey) ? c.carrier : 'Other carriers';
    case 'band': {
      const fc = freqClass(c.freqMHz);
      return fc ? (FREQ_CLASSES.find((f) => f.id === fc)?.label ?? fc) : 'Unknown band';
    }
  }
}

/** Heatmap colour for a quality in (0, 1]; returns [r, g, b, a]. */
export function heatColor(q: number, darkMap: boolean): [number, number, number, number] {
  const seq = ramp(darkMap).sequential;
  const i = Math.min(seq.length - 1, Math.floor(q * seq.length));
  const hex = seq[i];
  const n = parseInt(hex.slice(1), 16);
  const alpha = Math.round(255 * (0.16 + 0.5 * q));
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, alpha];
}
