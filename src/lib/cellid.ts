import type { Tech } from '../types';

/** Number of bits of an NR cell identity (NCI, 36 bits) that hold the gNB ID. */
export const DEFAULT_GNB_ID_BITS = 24;

/**
 * Splits a cell identity into a site (eNB/gNB/BTS) id and a sector/local id.
 *
 * - LTE: ECI (28 bit) = eNB ID (20 bit) + cell id (8 bit).
 * - NR:  NCI (36 bit) = gNB ID (22–32 bit, operator choice) + cell id.
 * - UMTS: UTRAN CI (28 bit) = RNC ID (12 bit) + CID (16 bit); many operators number
 *   sectors with the last decimal digit of the CID.
 * - GSM: 16 bit CI; the last decimal digit is commonly the sector.
 *
 * The UMTS/GSM rules are conventions, not standards, so callers should treat the
 * site id only as a grouping hint.
 */
export function decodeCellId(
  tech: Tech,
  cid: number,
  gnbBits = DEFAULT_GNB_ID_BITS,
): { siteId: number; sector: number } {
  switch (tech) {
    case 'LTE':
      return { siteId: Math.floor(cid / 256), sector: cid % 256 };
    case 'NR': {
      const div = 2 ** (36 - gnbBits);
      return { siteId: Math.floor(cid / div), sector: cid % div };
    }
    case 'UMTS': {
      const rnc = Math.floor(cid / 65536);
      const c = cid % 65536;
      return { siteId: rnc * 10000 + Math.floor(c / 10), sector: c % 10 };
    }
    case 'GSM':
      return { siteId: Math.floor(cid / 10), sector: cid % 10 };
    case 'CDMA':
    default:
      return { siteId: cid, sector: 0 };
  }
}

/** Formats a cell identity the way field engineers usually write it, e.g. "eNB 123456 · 1". */
export function formatCellIdentity(tech: Tech, cid?: number, siteId?: number, sector?: number): string {
  if (cid === undefined) return '—';
  if (siteId === undefined || sector === undefined) return String(cid);
  if (tech === 'LTE') return `eNB ${siteId} · cell ${sector}`;
  if (tech === 'NR') return `gNB ${siteId} · cell ${sector}`;
  return `CID ${cid}`;
}
