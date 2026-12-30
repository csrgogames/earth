// EARTH (web) - TerrainSampler tests against the shipped data packs.
// Expected base heights were cross-checked with an independent Python
// decoder (DataPipeline/earthpy/quantized_mesh.py semantics).

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  TerrainSampler,
  LandcoverClass,
  combineHeight,
  type TerrainTileSource,
  seabedShelfHeight,
} from "../src/geo/terrainSampler";

function packTile(level: number, x: number, y: number): Uint8Array {
  const path = new URL(
    `../../data/pack/terrain/${level}/${x}/${y}.terrain`,
    import.meta.url,
  );
  return new Uint8Array(readFileSync(path));
}

class StubSource implements TerrainTileSource {
  async fetchBytes(
    _kind: "terrain",
    level: number,
    x: number,
    y: number,
  ): Promise<Uint8Array> {
    return packTile(level, x, y);
  }
}

describe("TerrainSampler base heights (pack data)", () => {
  it("decodes the Hyderabad tile: land base is 0 m in this pack", async () => {
    const sampler = new TerrainSampler(new StubSource());
    await sampler.preloadAround(17.385, 78.487);
    const h = sampler.baseHeightAt(17.385, 78.487);
    expect(Math.abs(h)).toBeLessThan(0.5);
  });

  it("decodes Pacific bathymetry depth-class near -4000 m", async () => {
    const sampler = new TerrainSampler(new StubSource());
    await sampler.preloadAround(0, -150);
    const h = sampler.baseHeightAt(0, -150);
    expect(h).toBeLessThan(-3800);
    expect(h).toBeGreaterThan(-4300);
  });

  it("returns NaN base height where no tiles are loaded", () => {
    const sampler = new TerrainSampler(new StubSource());
    expect(Number.isNaN(sampler.baseHeightAt(17.385, 78.487))).toBe(true);
  });
});

describe("TerrainSampler land cover", () => {
  it("maps lat/lon to raster pixels (value == class id)", () => {
    const sampler = new TerrainSampler(new StubSource());
    const raster = new Uint8Array(1440 * 720);
    const setPx = (lat: number, lon: number, v: number) => {
      const px = Math.floor((((lon + 180) % 360) + 360) % 360 / 360 * 1440);
      const py = Math.floor((90 - lat) / 180 * 720);
      raster[py * 1440 + px] = v;
    };
    setPx(0, -150, LandcoverClass.Ocean);
    setPx(23, 10, LandcoverClass.Desert);
    setPx(17.385, 78.487, LandcoverClass.Plateau);
    sampler.setLandcoverRaster(raster, 1440, 720);
    expect(sampler.classAt(0, -150)).toBe(LandcoverClass.Ocean);
    expect(sampler.classAt(23, 10)).toBe(LandcoverClass.Desert);
    expect(sampler.classAt(17.385, 78.487)).toBe(LandcoverClass.Plateau);
    expect(sampler.classAt(-3, -62)).toBe(LandcoverClass.Unknown);
  });
});

describe("procedural relief (synthetic, labelled as such)", () => {
  it("gives the Himalaya real presence (class mountain)", () => {
    const h = combineHeight(28.0026, 86.8594, LandcoverClass.Mountain, 0);
    expect(h).toBeGreaterThan(250);
    expect(h).toBeLessThan(1200);
  });

  it("keeps the Sahara gentle (class desert)", () => {
    const h = combineHeight(23.0, 10.0, LandcoverClass.Desert, 0);
    expect(h).toBeGreaterThanOrEqual(0.3);
    expect(h).toBeLessThan(70);
  });

  it("keeps deep ocean at its charted depth", () => {
    expect(combineHeight(0, -150, LandcoverClass.Ocean, -4000)).toBe(-4000);
  });

  it("is deterministic", () => {
    const a = combineHeight(17.385, 78.487, LandcoverClass.Plateau, 0);
    const b = combineHeight(17.385, 78.487, LandcoverClass.Plateau, 0);
    expect(a).toBe(b);
    expect(a).toBeGreaterThan(1);
  });

  it("is continuous across the antimeridian", () => {
    const east = combineHeight(65, 179.999, LandcoverClass.Plain, 0);
    const west = combineHeight(65, -179.999, LandcoverClass.Plain, 0);
    expect(Math.abs(east - west)).toBeLessThan(8);
  });

  it("depresses inland water below the sea-level plane", () => {
    const h = combineHeight(53, -110, LandcoverClass.InlandWater, 0);
    expect(h).toBeLessThanOrEqual(-1.4);
  });
});


describe("seabedShelfHeight (visual ocean shelf)", () => {
  it("passes non-negative heights through unchanged", () => {
    expect(seabedShelfHeight(0)).toBe(0);
    expect(seabedShelfHeight(5)).toBe(5);
  });
  it("softens deep ocean floors to a bounded shelf", () => {
    expect(seabedShelfHeight(-4000)).toBeGreaterThan(-13.01);
    expect(seabedShelfHeight(-4000)).toBeLessThan(-12.9);
  });
  it("is monotonic and continuous at the shoreline", () => {
    expect(seabedShelfHeight(-10)).toBeLessThan(seabedShelfHeight(-2));
    expect(Math.abs(seabedShelfHeight(-0.01) + 0.01)).toBeLessThan(0.01);
  });
});
