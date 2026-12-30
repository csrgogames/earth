// Tiling scheme tests against the committed golden vectors (2770 entries)
// plus dateline/pole neighbour behaviour.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  isAncestorOf,
  numberOfXTilesAtLevel,
  numberOfYTilesAtLevel,
  tileChildren,
  tileForPoint,
  tileNeighbor,
  tileRectangle,
  type TileId,
} from "../src/geo/tiling";

interface GoldenTile {
  level: number;
  x: number;
  y: number;
  west: number;
  south: number;
  east: number;
  north: number;
}

interface GoldenPointTile {
  label: string;
  level: number;
  x: number;
  y: number;
}

interface GoldenLocationRef {
  name: string;
  latitude: number;
  longitude: number;
}

interface GoldenVectors {
  locations: GoldenLocationRef[];
  tiling: (GoldenTile | GoldenPointTile)[];
}

function isRectangleEntry(e: GoldenTile | GoldenPointTile): e is GoldenTile {
  return "west" in e;
}

const vectorsPath = fileURLToPath(
  new URL(
    "../../Assets/Geospatial/Tests/EditMode/GeospatialGoldenVectors.json",
    import.meta.url,
  ),
);
const vectors = JSON.parse(readFileSync(vectorsPath, "utf8")) as GoldenVectors;

describe("golden tiling rectangles", () => {
  it("matches all reference rectangles", () => {
    const rectangles = vectors.tiling.filter(isRectangleEntry);
    expect(rectangles.length).toBeGreaterThan(2000);
    for (const t of rectangles) {
      const rect = tileRectangle({ level: t.level, x: t.x, y: t.y });
      const where = `${t.level}/${t.x}/${t.y}`;
      expect(Math.abs(rect.west - t.west), `${where} west`).toBeLessThanOrEqual(1e-9);
      expect(Math.abs(rect.south - t.south), `${where} south`).toBeLessThanOrEqual(1e-9);
      expect(Math.abs(rect.east - t.east), `${where} east`).toBeLessThanOrEqual(1e-9);
      expect(Math.abs(rect.north - t.north), `${where} north`).toBeLessThanOrEqual(1e-9);
    }
  });

  it("tileForPoint finds the tile containing each rectangle centre", () => {
    for (const t of vectors.tiling.filter(isRectangleEntry)) {
      const centreLat = (t.south + t.north) / 2;
      const centreLon = (t.west + t.east) / 2;
      const found = tileForPoint(centreLat, centreLon, t.level);
      expect(found, `${t.level}/${t.x}/${t.y}`).toEqual({ level: t.level, x: t.x, y: t.y });
    }
  });

  it("tileForPoint matches the reference point-lookup entries", () => {
    // The final 40 tiling entries are {label: "point:<Location>:level<N>", ...}
    // cases generated from named locations. Assert those directly.
    const byName = new Map(vectors.locations.map((l) => [l.name, l]));
    const points = vectors.tiling.filter((e): e is GoldenPointTile => !isRectangleEntry(e));
    expect(points.length).toBe(40);
    for (const entry of points) {
      const match = /^point:(.+):level(\d+)$/.exec(entry.label);
      expect(match, entry.label).not.toBeNull();
      const loc = byName.get(match![1] as string);
      if (!loc) throw new Error(`unknown location for ${entry.label}`);
      const found = tileForPoint(loc.latitude, loc.longitude, entry.level);
      expect(found, entry.label).toEqual({ level: entry.level, x: entry.x, y: entry.y });
    }
  });
});

describe("tile scheme arithmetic", () => {
  it("doubles tile counts per level", () => {
    expect(numberOfXTilesAtLevel(0)).toBe(2);
    expect(numberOfYTilesAtLevel(0)).toBe(1);
    expect(numberOfXTilesAtLevel(4)).toBe(32);
    expect(numberOfYTilesAtLevel(4)).toBe(16);
  });

  it("children partition their parent", () => {
    const parent: TileId = { level: 2, x: 5, y: 2 };
    const parentRect = tileRectangle(parent);
    const parentArea = (parentRect.east - parentRect.west) * (parentRect.north - parentRect.south);
    let childArea = 0;
    for (const child of tileChildren(parent)) {
      expect(isAncestorOf(parent, child)).toBe(true);
      const r = tileRectangle(child);
      expect(r.west).toBeGreaterThanOrEqual(parentRect.west);
      expect(r.east).toBeLessThanOrEqual(parentRect.east);
      expect(r.south).toBeGreaterThanOrEqual(parentRect.south);
      expect(r.north).toBeLessThanOrEqual(parentRect.north);
      childArea += (r.east - r.west) * (r.north - r.south);
    }
    expect(childArea).toBeCloseTo(parentArea, 9);
    expect(isAncestorOf(parent, parent)).toBe(false);
  });
});

describe("dateline and pole neighbours", () => {
  it("wraps x across the antimeridian in both directions", () => {
    // Level 2: nx=8. Tile x=7 is the easternmost column.
    expect(tileNeighbor({ level: 2, x: 7, y: 1 }, 1, 0)).toEqual({ level: 2, x: 0, y: 1 });
    expect(tileNeighbor({ level: 2, x: 0, y: 1 }, -1, 0)).toEqual({ level: 2, x: 7, y: 1 });
  });

  it("returns null beyond the poles instead of wrapping latitude", () => {
    expect(tileNeighbor({ level: 2, x: 3, y: 0 }, 0, -1)).toBeNull();
    expect(tileNeighbor({ level: 2, x: 3, y: 3 }, 0, 1)).toBeNull();
    expect(tileNeighbor({ level: 2, x: 3, y: 0 }, 0, 1)).toEqual({ level: 2, x: 3, y: 1 });
  });

  it("tileForPoint wraps longitude and clamps latitude at the poles", () => {
    expect(tileForPoint(0, 180, 2)).toEqual({ level: 2, x: 0, y: 2 });
    expect(tileForPoint(90, 0, 2)).toEqual({ level: 2, x: 4, y: 3 });
    expect(tileForPoint(-90, 0, 2)).toEqual({ level: 2, x: 4, y: 0 });
  });
});
