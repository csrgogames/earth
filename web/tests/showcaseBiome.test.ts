import { describe, expect, it } from "vitest";
import { biomeProfileAt } from "../src/scene/biome";
import { LandcoverClass } from "../src/geo/terrainSampler";
import {
  SHOWCASE_SITE,
  combineHeight,
  showcaseHeightAt,
  showcaseOffsetToLatLon,
} from "../src/geo/terrainSampler";

describe("biomeProfileAt", () => {
  it("temperate forest is oak-led with rich fern understory", () => {
    const p = biomeProfileAt(LandcoverClass.Vegetated, 48.28, 300, 0.6);
    expect(p.weights.oak).toBeGreaterThan(0.3);
    expect(p.fern).toBeGreaterThan(0.3);
    expect(p.treeMul).toBe(1);
    expect(p.dryBush).toBe(0);
  });

  it("tropical wetland carries palms", () => {
    const p = biomeProfileAt(LandcoverClass.Wetland, 5, 50, 0.8);
    expect(p.weights.palm).toBeGreaterThan(0.2);
  });

  it("boreal forest is pine-dominated", () => {
    const p = biomeProfileAt(LandcoverClass.Vegetated, 66, 200, 0.5);
    expect(p.weights.pine).toBeGreaterThanOrEqual(0.7);
  });

  it("desert has no ferns, dry shrubs only, near-zero trees", () => {
    const p = biomeProfileAt(LandcoverClass.Desert, 24, 300, 0.1);
    expect(p.treeMul).toBeLessThanOrEqual(0.15);
    expect(p.fern).toBe(0);
    expect(p.dryBush).toBe(1);
  });

  it("ice and open water are bare", () => {
    expect(biomeProfileAt(LandcoverClass.Ice, -80, 2000, 0.5).treeMul).toBe(0);
    expect(biomeProfileAt(LandcoverClass.Ocean, 0, -10, 0.5).treeMul).toBe(0);
    expect(biomeProfileAt(LandcoverClass.InlandWater, 48, -2, 0.5).treeMul).toBe(0);
  });

  it("treeline thins to pine, then bare above 2700 m", () => {
    const high = biomeProfileAt(LandcoverClass.Mountain, 46, 2400, 0.5);
    expect(high.weights.pine).toBe(1);
    expect(biomeProfileAt(LandcoverClass.Mountain, 46, 3100, 0.5).treeMul).toBe(0);
  });

  it("savanna plain is acacia-led", () => {
    const p = biomeProfileAt(LandcoverClass.Plain, 8, 400, 0.3);
    expect(p.weights.acacia).toBeGreaterThan(0.4);
  });
});

describe("showcase shaping", () => {
  it("spawn anchor stays dry land", () => {
    const h = combineHeight(
      SHOWCASE_SITE.lat,
      SHOWCASE_SITE.lon,
      LandcoverClass.Vegetated,
      0,
    );
    expect(h).toBeGreaterThan(0.3);
  });

  it("lake centre is submerged below sea level", () => {
    const c = showcaseOffsetToLatLon(150, 215);
    const h = combineHeight(c.lat, c.lon, LandcoverClass.Vegetated, 0);
    expect(h).toBeLessThan(-1);
  });

  it("river centreline point is submerged", () => {
    const c = showcaseOffsetToLatLon(70, 130);
    const h = combineHeight(c.lat, c.lon, LandcoverClass.Vegetated, 0);
    expect(h).toBeLessThan(-0.5);
  });

  it("far away from the site shaping is inactive", () => {
    expect(showcaseHeightAt(40, 8.23, 100)).toBeNull();
    expect(showcaseHeightAt(48.28, 20, 100)).toBeNull();
  });

  it("view corridor falls from the spawn pad toward the lake", () => {
    // 70 m toward the lake centre from the anchor: well below the pad.
    const len = Math.hypot(150, 215);
    const c = showcaseOffsetToLatLon((70 * 150) / len, (70 * 215) / len);
    const h = showcaseHeightAt(c.lat, c.lon, 48);
    expect(h).not.toBeNull();
    expect(h as number).toBeLessThan(34);
    expect(h as number).toBeGreaterThan(-2.5);
  });

  it("shaping never raises a charted deep floor", () => {
    const c = showcaseOffsetToLatLon(150, 215);
    expect(showcaseHeightAt(c.lat, c.lon, -50)).toBe(-50);
  });
});
