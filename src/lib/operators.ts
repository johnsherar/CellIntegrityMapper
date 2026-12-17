import table from '../data/operators.json';
import type { Tech } from '../types';

const OPERATORS = table as unknown as Record<string, [string, string]>;

/** Test-network MCC used by the built-in demo data (ITU reserves MCC 001 for testing). */
export const DEMO_MCC = 1;

export const DEMO_CARRIERS: Record<number, string> = {
  1: 'Aurora Mobile',
  2: 'Beacon Wireless',
  3: 'Cobalt Telecom',
  4: 'Drift Networks',
};

/** Brands the MCC/MNC list spells several ways, shown and filtered as one carrier. */
const BRAND_ALIASES: Record<string, string> = {
  'Verizon Wireless': 'Verizon',
  'AT&T Mobility': 'AT&T',
  // AT&T builds and runs FirstNet, the US public-safety network.
  FirstNet: 'FirstNet (AT&T)',
};

/** Carrier brand for an MCC/MNC pair, e.g. (310, 260) → "T-Mobile". */
export function carrierName(mcc: number, mnc: number): string {
  if (mcc === DEMO_MCC && DEMO_CARRIERS[mnc]) return `${DEMO_CARRIERS[mnc]} (demo)`;
  const hit = OPERATORS[`${mcc}-${mnc}`];
  if (hit) return BRAND_ALIASES[hit[0]] ?? hit[0];
  return `MCC ${mcc} / MNC ${String(mnc).padStart(2, '0')}`;
}

/** Normalised key so that one brand using several MNCs is filtered as one carrier. */
export function carrierKeyFor(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

export function carrierFor(mcc: number, mnc: number): { carrier: string; carrierKey: string } {
  const carrier = carrierName(mcc, mnc);
  return { carrier, carrierKey: carrierKeyFor(carrier) };
}

/**
 * Carrier of a crowd-sourced (OpenCelliD-style) record. CDMA records hold the system ID
 * (SID) where other radios hold the network code, so their carrier is not known.
 */
export function measuredCarrier(tech: Tech, mcc: number, mnc: number): { carrier: string; carrierKey: string } {
  if (tech !== 'CDMA') return carrierFor(mcc, mnc);
  const carrier = `CDMA network (SID ${mnc})`;
  return { carrier, carrierKey: carrierKeyFor(carrier) };
}
