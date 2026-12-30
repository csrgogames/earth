// EARTH (web) - terrain height + land-cover sampler for ground mode.
//
// Two layers, kept strictly separate and honestly labelled in the UI:
//
//  1. BASE heights decoded from the shipped Natural Earth terrain pack
//     (level 4, 0.25° tiles, 33x33 grid). In this pack land is a flat 0 m
//     base surface and the oceans carry depth-class bathymetry
//     (0 .. -10000 m). This layer is real pack data: it is the coastline
//     and the ocean floor, nothing more.
//
//  2. PROCEDURAL relief generated from deterministic value-noise over
//     lat/lon, shaped by the (coarse, 0.25°) land-cover class. This is
//     synthetic scenery — hills and mountains that make the ground layer
//     playable — and is labelled as procedural in the Data & accuracy
//     panel. It is NOT a measured DEM.
//
// Vertex ordering note: the Python encoder renumbers vertices by first
// appearance in the triangle stream (see DataPipeline/earthpy/
// quantized_mesh.py), so tiles are indexed here purely by quantized
// (u, v) coordinates — emission order is irrelevant.

import { TileClient } from "../data/tileClient";
import { clamp } from "./geodesy";
import { decodeQuantizedMeshPayload, dequantizeHeight } from "./quantizedMesh";
import { fbm, ridgedFbm, smoothstep, valueNoise } from "../util/noise";

/** Terrain pack level used for ground sampling (0.25° tiles, 32 cells). */
export const TERRAIN_LEVEL = 4;
const GRID_CELLS = 32; // 33x33 vertices per tile
const LAND_W = 1440;
const LAND_H = 720;

export const LandcoverClass = {
  Unknown: 0,
  Ocean: 1,
  InlandWater: 2,
  Ice: 3,
  Desert: 4,
  Mountain: 5,
  Tundra: 6,
  Plain: 7,
  Plateau: 8,
  Lowland: 9,
  Wetland: 10,
  Valley: 11,
  Foothills: 12,
  Vegetated: 13,
} as const;

export type LandcoverClassId = (typeof LandcoverClass)[keyof typeof LandcoverClass];

export const LANDCOVER_NAMES: Record<number, string> = {
  0: "unknown",
  1: "ocean",
  2: "inland water",
  3: "ice and glacier",
  4: "desert",
  5: "mountain range",
  6: "tundra",
  7: "plain and grassland",
  8: "plateau",
  9: "lowland",
  10: "wetland",
  11: "valley",
  12: "foothills",
  13: "vegetated region",
};

interface DecodedTerrainTile {
  /** [rowFromSouth * 33 + col] heights in metres. */
  heights: Float32Array;
}

/** Minimal client surface the sampler needs (real TileClient or a test stub). */
export interface TerrainTileSource {
  fetchBytes(
    kind: "terrain",
    level: number,
    x: number,
    y: number,
    signal?: AbortSignal,
  ): Promise<Uint8Array>;
}

export class TerrainSampler {
  private readonly source: TerrainTileSource;
  private readonly tiles = new Map<string, DecodedTerrainTile>();
  private landcover: Uint8Array | null = null;
  private landcoverW = LAND_W;
  private landcoverH = LAND_H;

  constructor(source: TerrainTileSource) {
    this.source = source;
  }

  // -- tile loading --------------------------------------------------------

  private tileKey(x: number, y: number): string {
    return `${x}/${y}`;
  }

  private async loadTile(x: number, y: number): Promise<DecodedTerrainTile | null> {
    const nx = 2 << TERRAIN_LEVEL;
    const ny = 1 << TERRAIN_LEVEL;
    const wx = ((x % nx) + nx) % nx;
    if (y < 0 || y >= ny) {
      return null;
    }
    const key = this.tileKey(wx, y);
    const cached = this.tiles.get(key);
    if (cached) {
      return cached;
    }
    try {
      const bytes = await this.source.fetchBytes("terrain", TERRAIN_LEVEL, wx, y);
      const decoded = await decodeQuantizedMeshPayload(bytes);
      const grid = (GRID_CELLS + 1) * (GRID_CELLS + 1);
      const heights = new Float32Array(grid);
      heights.fill(Number.NaN);
      for (let i = 0; i < decoded.u.length; i++) {
        const col = Math.round(((decoded.u[i] as number) * GRID_CELLS) / 32767);
        const rowS = Math.round(((decoded.v[i] as number) * GRID_CELLS) / 32767);
        if (col >= 0 && col <= GRID_CELLS && rowS >= 0 && rowS <= GRID_CELLS) {
          heights[rowS * (GRID_CELLS + 1) + col] = dequantizeHeight(decoded, decoded.height[i] as number);
        }
      }
      const tile: DecodedTerrainTile = { heights };
      this.tiles.set(key, tile);
      return tile;
    } catch {
      return null; // missing tile: callers fall back gracefully, never crash
    }
  }

  /** Preload the tile containing (lat, lon) and its 8 neighbours. */
  async preloadAround(latDeg: number, lonDeg: number): Promise<void> {
    const { x, y } = tileCoordsAt(latDeg, lonDeg, TERRAIN_LEVEL);
    const jobs: Promise<unknown>[] = [];
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        jobs.push(this.loadTile(x + dx, y + dy));
      }
    }
    await Promise.all(jobs);
  }

  // -- land cover ----------------------------------------------------------

  /** Install a decoded grayscale land-cover raster (value == class id). */
  setLandcoverRaster(data: Uint8Array, width: number, height: number): void {
    this.landcover = data;
    this.landcoverW = width;
    this.landcoverH = height;
  }

  get landcoverReady(): boolean {
    return this.landcover !== null;
  }

  /** Fetch and decode data/landcover/landcover.png (1440x720, 8-bit gray). */
  async loadLandcover(url: string): Promise<boolean> {
    try {
      const response = await fetch(url);
      if (!response.ok) {
        return false;
      }
      const blob = await response.blob();
      const bitmap = await createImageBitmap(blob);
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        return false;
      }
      ctx.drawImage(bitmap, 0, 0);
      const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const gray = new Uint8Array(canvas.width * canvas.height);
      for (let i = 0; i < gray.length; i++) {
        gray[i] = image.data[i * 4] as number; // grayscale PNG: R == class id
      }
      this.setLandcoverRaster(gray, canvas.width, canvas.height);
      return true;
    } catch {
      return false;
    }
  }

  /** Land-cover class id at a point (0 = unknown when no raster is loaded). */
  classAt(latDeg: number, lonDeg: number): number {
    if (!this.landcover) {
      return LandcoverClass.Unknown;
    }
    const w = this.landcoverW;
    const h = this.landcoverH;
    let px = Math.floor((((lonDeg + 180) % 360) + 360) % 360 / 360 * w);
    if (px >= w) px = w - 1;
    let py = Math.floor((90 - clamp(latDeg, -90, 90)) / 180 * h);
    if (py >= h) py = h - 1;
    if (py < 0) py = 0;
    return this.landcover[py * w + px] ?? 0;
  }

  // -- base heights (pack data) ---------------------------------------------

  private gridValue(tileX: number, tileY: number, col: number, rowS: number): number {
    const tile = this.tiles.get(this.tileKey(tileX, tileY));
    if (!tile) {
      return Number.NaN;
    }
    return tile.heights[rowS * (GRID_CELLS + 1) + col] ?? Number.NaN;
  }

  /**
   * Bilinear base height from the terrain pack, continuous across tile
   * borders (and across the antimeridian). NaN when tiles are not loaded.
   */
  baseHeightAt(latDeg: number, lonDeg: number): number {
    const nx = 2 << TERRAIN_LEVEL;
    const ny = 1 << TERRAIN_LEVEL;
    const totalX = nx * GRID_CELLS;
    const totalY = ny * GRID_CELLS;
    const lon = ((lonDeg + 180) % 360 + 360) % 360 - 180;
    const gx = ((lon + 180) / 360) * totalX;
    const gy = ((clamp(latDeg, -90, 90) + 90) / 180) * totalY;
    const x0 = Math.floor(gx);
    const y0 = Math.floor(gy);
    const tx = gx - x0;
    const ty = gy - y0;
    const x0w = ((x0 % totalX) + totalX) % totalX;
    const x1w = (x0w + 1) % totalX;
    const y0c = Math.min(Math.max(y0, 0), totalY - 1);
    const y1c = Math.min(y0c + 1, totalY - 1);
    const sample = (gxCell: number, gyCell: number): number => {
      const txk = Math.floor(gxCell / (GRID_CELLS + 1)) === -1 ? 0 : Math.floor(gxCell / GRID_CELLS);
      void txk;
      const tileX = Math.floor(gxCell / GRID_CELLS);
      const tileY = Math.floor(gyCell / GRID_CELLS);
      const col = gxCell - tileX * GRID_CELLS;
      const rowS = gyCell - tileY * GRID_CELLS;
      const wrappedX = ((tileX % nx) + nx) % nx;
      const clampedY = Math.min(Math.max(tileY, 0), ny - 1);
      return this.gridValue(wrappedX, clampedY, col, rowS);
    };
    const h00 = sample(x0w, y0c);
    const h10 = sample(x1w, y0c);
    const h01 = sample(x0w, y1c);
    const h11 = sample(x1w, y1c);
    if ([h00, h10, h01, h11].some((v) => Number.isNaN(v))) {
      // Fall back to the nearest available corner rather than NaN so the
      // player never falls through the world near a tile edge.
      const any = [h00, h10, h01, h11].find((v) => !Number.isNaN(v));
      return any ?? Number.NaN;
    }
    return (
      h00 * (1 - tx) * (1 - ty) +
      h10 * tx * (1 - ty) +
      h01 * (1 - tx) * ty +
      h11 * tx * ty
    );
  }

  // -- procedural relief + final ground height ------------------------------

  /**
   * Final walkable height in metres: pack base + procedural relief.
   * Pure function of (lat, lon) once tiles/raster are loaded elsewhere;
   * class comes from the caller-supplied sampler state via classAt.
   */
  groundHeightAt(latDeg: number, lonDeg: number): number {
    const base = this.baseHeightAt(latDeg, lonDeg);
    const safeBase = Number.isNaN(base) ? 0 : base;
    const cls = this.classAt(latDeg, lonDeg);
    return combineHeight(latDeg, lonDeg, cls, safeBase);
  }
}

/** Tile coordinates (level L) containing a point. x wraps, y clamps. */
export function tileCoordsAt(latDeg: number, lonDeg: number, level: number): { x: number; y: number } {
  const nx = 2 << level;
  const ny = 1 << level;
  const lon = ((lonDeg + 180) % 360 + 360) % 360 - 180;
  const x = Math.floor(((lon + 180) / 360) * nx);
  const y = Math.min(ny - 1, Math.max(0, Math.floor(((clamp(latDeg, -90, 90) + 90) / 180) * ny)));
  return { x: ((x % nx) + nx) % nx, y };
}

/**
 * Procedural relief amplitude (m) per land-cover class. Synthetic scenery:
 * shaped like the region (mountains in mountain regions, dunes in deserts)
 * but invented, and labelled as such in the UI.
 */
const CLASS_AMPLITUDE: Record<number, number> = {
  [LandcoverClass.Unknown]: 120,
  [LandcoverClass.Ocean]: 0,
  [LandcoverClass.InlandWater]: 0,
  [LandcoverClass.Ice]: 600,
  [LandcoverClass.Desert]: 26,
  [LandcoverClass.Mountain]: 1150,
  [LandcoverClass.Tundra]: 70,
  [LandcoverClass.Plain]: 42,
  [LandcoverClass.Plateau]: 380,
  [LandcoverClass.Lowland]: 26,
  [LandcoverClass.Wetland]: 7,
  [LandcoverClass.Valley]: 60,
  [LandcoverClass.Foothills]: 210,
  [LandcoverClass.Vegetated]: 95,
};

const RELIEF_SEED = 1723;

/**
 * Visual seabed shelf for ocean areas (metres). The pack's ocean floors sit
 * at depth-class values (-1000s of metres); rendered raw, the local ground
 * patch would drop kilometres below the wading player and read as floating
 * over a void. This soft clamp compresses deep floors onto a gentle shelf
 * (asymptote -13 m) for *rendering/physics-local* use only — the sampler's
 * charted values remain the truth for the elevation readout. Pure function,
 * continuous at the shoreline (h = 0). Exported for tests.
 */
export function seabedShelfHeight(baseHeightM: number): number {
  if (baseHeightM >= 0) {
    return baseHeightM;
  }
  return -13 * (1 - Math.exp(baseHeightM / 18));
}

/**
 * Combine charted base height with procedural relief. Exported for tests.
 * `baseHeight` is the pack value (land ~0, ocean negative depth-class).
 */
export function combineHeight(
  latDeg: number,
  lonDeg: number,
  classId: number,
  baseHeight: number,
): number {
  const lat = clamp(latDeg, -90, 90);
  const lon = ((lonDeg + 180) % 360 + 360) % 360 - 180;

  // Deep ocean: keep the charted depth-class floor, add nothing.
  if (classId === LandcoverClass.Ocean && baseHeight < -4) {
    return baseHeight;
  }
  // Shallow coastal water (class ocean but near a charted shoreline):
  // blend the floor up toward the beach.
  if (classId === LandcoverClass.Ocean) {
    const shore = smoothstep(-60, -2, baseHeight);
    return baseHeight + shore * 6;
  }

  const coast = smoothstep(-90, 0, baseHeight); // 0 well offshore -> 1 on land
  let amp = CLASS_AMPLITUDE[classId] ?? 120;

  // Ice sheets: the plateau grows toward the pole (procedural, but plainly
  // shaped like Greenland/Antarctica rather than Alpine).
  if (classId === LandcoverClass.Ice) {
    const polar = smoothstep(62, 84, Math.abs(lat));
    amp = 140 + 2400 * polar;
  }

  const ridged =
    classId === LandcoverClass.Mountain ||
    classId === LandcoverClass.Plateau ||
    classId === LandcoverClass.Foothills;

  // Frequencies are integer cells/degree so the lattice period wraps
  // seamlessly at the antimeridian (period = freq * 360).
  let shape: number;
  if (ridged) {
    shape =
      0.62 * ridgedFbm(lon, lat, RELIEF_SEED, 4, 6, 6 * 360) +
      0.38 * fbm(lon, lat, RELIEF_SEED + 55, 3, 24, 24 * 360);
  } else {
    shape = fbm(lon, lat, RELIEF_SEED, 4, 6, 6 * 360);
  }

  // Patch-scale mid relief (~1.2 km wavelength, 90 cells/deg): the macro
  // shape alone is an ~18 km swell, invisible inside the 2-5 km ground
  // patch (baseline audit D4). This octave is what reads as local rolling
  // terrain at walking scale.
  const mid = fbm(lon, lat, RELIEF_SEED + 31, 4, 90, 90 * 360);
  shape = shape * 0.66 + mid * 0.34;

  // Micro-relief (~200 m and ~70 m wavelengths) so the ground is never a
  // glassy billiard table even on plains; amplitude follows the macro shape.
  const micro =
    0.65 * valueNoise(lon * 540, lat * 540, RELIEF_SEED + 900, 540 * 360) +
    0.35 * valueNoise(lon * 1620, lat * 1620, RELIEF_SEED + 901, 1620 * 360);
  const microAmp = 0.5 + amp * 0.01;

  let relief = shape * amp + (micro - 0.5) * 2 * microAmp;

  if (classId === LandcoverClass.Desert) {
    // Dune field: soft corduroy ridges riding on the macro shape.
    const dune = Math.sin((lon * 810 + lat * 620) * Math.PI * 2 + shape * 9.0);
    relief += dune * 3.5 * (0.4 + shape);
  }

  relief *= coast > 0 ? Math.max(coast, 0.12) : 0;

  if (classId === LandcoverClass.InlandWater) {
    // Lakes sit in a depression so the sea-level water plane fills them.
    return Math.min(baseHeight + relief * 0.2, -1.4);
  }
  if (classId === LandcoverClass.Wetland) {
    return baseHeight + Math.max(relief, 0.08);
  }
  // Guaranteed dry land for other terrestrial classes (beach strip handled
  // by vertex colour, not by flooding the spawn point).
  return baseHeight + Math.max(relief, 0.3);
}

/** Convenience: sampler a caller can construct without fetching anything. */
export function createTerrainSampler(client: TileClient): TerrainSampler {
  return new TerrainSampler(client);
}
