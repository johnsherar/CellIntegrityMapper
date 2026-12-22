// Types for packs.mjs, for the tests that build packs as the deploy does.
import type { PackList } from '../src/lib/packs';

export const PACK_FORMAT: number;
export const PACK_SIDE: number;
export function encodeCells(rows: string[], row: number, col: number, tileDeg: number): string;
export function encodeMasts(elements: { type: string; id: number; lat: number; lon: number; tags?: Record<string, string> }[]): string;
export function packText(tiles: [key: string, lines: string][]): string;
export function makePacks(tiles: Map<string, string>, write: (path: string, data: Uint8Array) => void, side?: number): PackList;
export function writePacks(outDir: string, tiles: Map<string, string>): PackList;
