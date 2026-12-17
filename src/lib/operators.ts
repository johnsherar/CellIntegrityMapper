import table from '../data/operators.json';

const OPERATORS = table as unknown as Record<string, [string, string]>;

/** Test-network MCC used by the built-in demo data (ITU reserves MCC 001 for testing). */
export const DEMO_MCC = 1;

export const DEMO_CARRIERS: Record<number, string> = {
  1: 'Aurora Mobile',
  2: 'Beacon Wireless',
  3: 'Cobalt Telecom',
  4: 'Drift Networks',
};

/** Carrier brand for an MCC/MNC pair, e.g. (310, 260) → "T-Mobile". */
export function carrierName(mcc: number, mnc: number): string {
  if (mcc === DEMO_MCC && DEMO_CARRIERS[mnc]) return `${DEMO_CARRIERS[mnc]} (demo)`;
  const hit = OPERATORS[`${mcc}-${mnc}`];
  if (hit) return hit[0];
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
