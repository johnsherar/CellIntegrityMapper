/** Where the terrain tiles are (Terrain Tiles on AWS; see elevation.ts). */
export const TERRAIN_TILES = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium';
export const TERRAIN_ZOOM = 11;

export const terrainTileUrl = (x: number, y: number, z = TERRAIN_ZOOM) => `${TERRAIN_TILES}/${z}/${x}/${y}.png`;
