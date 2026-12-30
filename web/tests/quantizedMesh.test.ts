// Quantized-mesh codec tests against REAL shipped tiles from data/pack,
// with vertex/triangle counts taken from the pack's own tiles.json catalog.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  decodeQuantizedMesh,
  decodeQuantizedMeshPayload,
  dequantizeHeight,
  MAX_QUANTIZED_VALUE,
} from "../src/geo/quantizedMesh";

interface TerrainCatalogEntry {
  path: string;
  vertex_count: number;
  triangle_count: number;
  minimum_height: number;
  maximum_height: number;
}

interface TerrainCatalog {
  tiles: TerrainCatalogEntry[];
}

function repoFile(relative: string): string {
  return fileURLToPath(new URL(`../../${relative}`, import.meta.url));
}

const catalog = JSON.parse(
  readFileSync(repoFile("data/pack/terrain/tiles.json"), "utf8"),
) as TerrainCatalog;

function catalogEntry(path: string): TerrainCatalogEntry {
  const entry = catalog.tiles.find((t) => t.path === path);
  if (!entry) throw new Error(`tile ${path} not in catalog`);
  return entry;
}

describe("decoder vs shipped tiles", () => {
  it.each(["0/0/0.terrain", "4/8/6.terrain"])("decodes %s (gzip) matching its catalog entry", async (path) => {
    const meta = catalogEntry(path);
    const bytes = new Uint8Array(readFileSync(repoFile(`data/pack/terrain/${path}`)));
    // Shipped payloads are gzip-compressed (magic 1f 8b).
    expect(bytes[0]).toBe(0x1f);
    expect(bytes[1]).toBe(0x8b);

    const tile = await decodeQuantizedMeshPayload(bytes);
    expect(tile.u.length).toBe(meta.vertex_count);
    expect(tile.v.length).toBe(meta.vertex_count);
    expect(tile.height.length).toBe(meta.vertex_count);
    expect(tile.indices.length).toBe(meta.triangle_count * 3);
    expect(tile.minimumHeight).toBeCloseTo(meta.minimum_height, 3);
    expect(tile.maximumHeight).toBeCloseTo(meta.maximum_height, 3);

    let minQ = Infinity;
    let maxQ = -Infinity;
    for (let i = 0; i < tile.u.length; i++) {
      expect(tile.u[i]).toBeLessThanOrEqual(MAX_QUANTIZED_VALUE);
      expect(tile.v[i]).toBeLessThanOrEqual(MAX_QUANTIZED_VALUE);
      const hq = tile.height[i] as number;
      minQ = Math.min(minQ, hq);
      maxQ = Math.max(maxQ, hq);
    }
    expect(minQ).toBeGreaterThanOrEqual(0);
    expect(maxQ).toBeLessThanOrEqual(MAX_QUANTIZED_VALUE);

    for (const idx of tile.indices) {
      expect(idx).toBeLessThan(tile.u.length);
    }

    // Dequantised heights stay inside the tile's declared range.
    const lo = dequantizeHeight(tile, minQ);
    const hi = dequantizeHeight(tile, maxQ);
    expect(lo).toBeGreaterThanOrEqual(tile.minimumHeight - 1e-3);
    expect(hi).toBeLessThanOrEqual(tile.maximumHeight + 1e-3);

    // Tile centres lie on/near the Earth (heights add at most ~11 km).
    const r = Math.hypot(tile.center[0], tile.center[1], tile.center[2]);
    expect(r).toBeGreaterThan(6.3e6);
    expect(r).toBeLessThan(6.45e6);

    // Edge index lists exist (used later for seam stitching).
    expect(tile.westEdge.length).toBeGreaterThan(0);
    expect(tile.southEdge.length).toBeGreaterThan(0);
    expect(tile.eastEdge.length).toBeGreaterThan(0);
    expect(tile.northEdge.length).toBeGreaterThan(0);
  });

  it("decodes the level-0 whole-globe tile as a 33x33 grid", async () => {
    const bytes = new Uint8Array(readFileSync(repoFile("data/pack/terrain/0/0/0.terrain")));
    const tile = await decodeQuantizedMeshPayload(bytes);
    expect(tile.u.length).toBe(33 * 33);
  });

  it("rejects truncated payloads with a clear error", () => {
    expect(() => decodeQuantizedMesh(new Uint8Array(10))).toThrow(/shorter than/);
    const bytes = new Uint8Array(readFileSync(repoFile("data/pack/terrain/0/0/0.terrain")));
    // Inflate a few bytes then truncate the raw stream mid-vertex-data:
    // use the raw decoder on gzip bytes sliced short — must throw, not corrupt.
    expect(() => decodeQuantizedMesh(bytes.slice(0, 40))).toThrow();
  });
});
