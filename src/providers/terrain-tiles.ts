/** Where the terrain tiles are (Terrain Tiles on AWS; see elevation.ts), and which cover a place. */
import type { LatLon } from '../types';

export const TERRAIN_TILES = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium';
export const TERRAIN_ZOOM = 11;
/** Pixels along each side of a tile. */
export const TERRAIN_TILE_SIZE = 256;

export const terrainTileUrl = (x: number, y: number, z = TERRAIN_ZOOM) => `${TERRAIN_TILES}/${z}/${x}/${y}.png`;

/** Position on the zoom-`z` world map in pixels (Web Mercator, 256-pixel tiles). */
export function worldPixel(p: LatLon, z = TERRAIN_ZOOM): { x: number; y: number } {
  const n = TERRAIN_TILE_SIZE * 2 ** z;
  const s = Math.sin((Math.max(-85.05, Math.min(85.05, p.lat)) * Math.PI) / 180);
  return { x: ((p.lon + 180) / 360) * n, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n };
}

/** The tiles (x, y at TERRAIN_ZOOM) covering a box around `center`, for keeping them on the device. */
export function terrainTilesAround(center: LatLon, radiusM: number): { x: number; y: number }[] {
  const dLat = radiusM / 111_320;
  const dLon = radiusM / (111_320 * Math.max(0.01, Math.cos((center.lat * Math.PI) / 180)));
  const nw = worldPixel({ lat: center.lat + dLat, lon: center.lon - dLon });
  const se = worldPixel({ lat: center.lat - dLat, lon: center.lon + dLon });
  const tile = (px: number) => Math.floor(px / TERRAIN_TILE_SIZE);
  const out: { x: number; y: number }[] = [];
  const max = 2 ** TERRAIN_ZOOM - 1;
  for (let y = Math.max(0, tile(nw.y)); y <= Math.min(max, tile(se.y)); y++) {
    for (let x = tile(nw.x); x <= tile(se.x); x++) out.push({ x: ((x % (max + 1)) + max + 1) % (max + 1), y });
  }
  return out;
}
