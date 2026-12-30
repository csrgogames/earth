// EARTH - geographic (EPSG:4326) quadtree tiling scheme (TypeScript port).
//
// Faithful port of Assets/Geospatial/Runtime/EarthTilingScheme.cs. Level 0 has
// 2x1 tiles; each level doubles both counts. y grows NORTHWARD from -90
// (y=0 is the southernmost row). Longitude wraps at the antimeridian;
// latitude does not wrap (neighbours beyond a pole do not exist).

import { wrapLongitude } from "./geodesy";

export interface TileId {
  level: number;
  x: number;
  y: number;
}

export interface TileRectangle {
  west: number;
  south: number;
  east: number;
  north: number;
}

export function numberOfXTilesAtLevel(level: number): number {
  return 2 << level;
}

export function numberOfYTilesAtLevel(level: number): number {
  return 1 << level;
}

export function tileCountAtLevel(level: number): number {
  return numberOfXTilesAtLevel(level) * numberOfYTilesAtLevel(level);
}

/** Geographic bounds of a tile. */
export function tileRectangle(tile: TileId): TileRectangle {
  if (tile.level < 0) {
    throw new RangeError(`Level must be >= 0, got ${tile.level}.`);
  }
  const nx = numberOfXTilesAtLevel(tile.level);
  const ny = numberOfYTilesAtLevel(tile.level);
  const width = 360.0 / nx;
  const height = 180.0 / ny;
  const west = -180.0 + tile.x * width;
  const south = -90.0 + tile.y * height;
  return { west, south, east: west + width, north: south + height };
}

/** Tile containing a geographic point at a given level. */
export function tileForPoint(latDeg: number, lonDeg: number, level: number): TileId {
  const nx = numberOfXTilesAtLevel(level);
  const ny = numberOfYTilesAtLevel(level);
  const wrappedLon = wrapLongitude(lonDeg);

  let x = Math.floor(((wrappedLon + 180.0) / 360.0) * nx);
  let y = Math.floor(((latDeg + 90.0) / 180.0) * ny);

  x = Math.max(0, Math.min(nx - 1, x));
  y = Math.max(0, Math.min(ny - 1, y));

  return { level, x, y };
}

/** The four children of a tile, in (dx, dy) order. */
export function tileChildren(tile: TileId): TileId[] {
  const result: TileId[] = [];
  for (let dx = 0; dx <= 1; dx++) {
    for (let dy = 0; dy <= 1; dy++) {
      result.push({ level: tile.level + 1, x: tile.x * 2 + dx, y: tile.y * 2 + dy });
    }
  }
  return result;
}

/** True when `ancestor` strictly contains `tile`. */
export function isAncestorOf(ancestor: TileId, tile: TileId): boolean {
  if (ancestor.level >= tile.level) {
    return false;
  }
  const shift = tile.level - ancestor.level;
  return tile.x >> shift === ancestor.x && tile.y >> shift === ancestor.y;
}

/**
 * Neighbouring tile offset by (dx, dy). X wraps around the antimeridian
 * (dateline neighbours are real tiles). Returns null when the neighbour
 * would lie beyond a pole.
 */
export function tileNeighbor(tile: TileId, dx: number, dy: number): TileId | null {
  const nx = numberOfXTilesAtLevel(tile.level);
  const ny = numberOfYTilesAtLevel(tile.level);
  const y = tile.y + dy;
  if (y < 0 || y > ny - 1) {
    return null;
  }
  const x = (((tile.x + dx) % nx) + nx) % nx;
  return { level: tile.level, x, y };
}

/** Pack-relative tile key, e.g. "2/3/1". */
export function tileKey(tile: TileId): string {
  return `${tile.level}/${tile.x}/${tile.y}`;
}
