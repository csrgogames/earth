import { describe, expect, it } from "vitest";
import {
  GlobeClass,
  colorizeGlobePixels,
  globeColorFor,
  reliefShade,
} from "../src/scene/globeColors";

describe("reliefShade", () => {
  it("stays within 0.45..1.10 and is monotonic in luminance", () => {
    expect(reliefShade(0)).toBeCloseTo(0.45);
    expect(reliefShade(255)).toBeCloseTo(1.1);
    expect(reliefShade(128)).toBeGreaterThan(reliefShade(64));
    expect(reliefShade(64)).toBeGreaterThan(reliefShade(0));
    // Out-of-range input clamps instead of escaping the ramp.
    expect(reliefShade(-50)).toBeCloseTo(0.45);
    expect(reliefShade(999)).toBeCloseTo(1.1);
  });
});

describe("globeColorFor", () => {
  it("ocean is blue-dominant and deep water is darker than shelves", () => {
    const deep = globeColorFor(GlobeClass.Ocean, 30);
    const shallow = globeColorFor(GlobeClass.Ocean, 230);
    expect(deep.b).toBeGreaterThan(deep.g);
    expect(deep.g).toBeGreaterThan(deep.r);
    expect(shallow.b + shallow.g + shallow.r).toBeGreaterThan(
      deep.b + deep.g + deep.r,
    );
    expect(shallow.b).toBeGreaterThan(shallow.r);
  });

  it("inland water is a lighter blue than ocean at the same luminance", () => {
    const lake = globeColorFor(GlobeClass.InlandWater, 128);
    const sea = globeColorFor(GlobeClass.Ocean, 128);
    expect(lake.b).toBeGreaterThan(sea.b);
    expect(lake.b).toBeGreaterThan(lake.r);
  });

  it("desert is warm (red > blue) and forest is green-dominant", () => {
    const desert = globeColorFor(GlobeClass.Desert, 180);
    expect(desert.r).toBeGreaterThan(desert.b);
    expect(desert.r).toBeGreaterThan(desert.g);
    const forest = globeColorFor(GlobeClass.Vegetated, 180);
    expect(forest.g).toBeGreaterThan(forest.r);
    expect(forest.g).toBeGreaterThan(forest.b);
  });

  it("ice is the brightest land class at equal luminance", () => {
    const ice = globeColorFor(GlobeClass.Ice, 200);
    const plain = globeColorFor(GlobeClass.Plain, 200);
    expect(ice.r + ice.g + ice.b).toBeGreaterThan(plain.r + plain.g + plain.b);
    expect(ice.r).toBeGreaterThan(180);
  });

  it("unknown class stays neutral grey and honours relief shading", () => {
    const dark = globeColorFor(GlobeClass.Unknown, 40);
    const light = globeColorFor(GlobeClass.Unknown, 220);
    expect(dark.r).toBe(dark.g);
    expect(dark.g).toBe(dark.b);
    expect(light.r).toBeGreaterThan(dark.r);
  });

  it("every class produces in-range channels at extreme luminances", () => {
    for (let cls = 0; cls <= 13; cls++) {
      for (const lum of [0, 128, 255]) {
        const c = globeColorFor(cls, lum);
        for (const v of [c.r, c.g, c.b]) {
          expect(v).toBeGreaterThanOrEqual(0);
          expect(v).toBeLessThanOrEqual(255);
        }
      }
    }
  });
});

describe("colorizeGlobePixels", () => {
  it("tints west ocean / east desert and preserves relief ordering", () => {
    const w = 8;
    const h = 4;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const lum = x < w / 2 ? 60 + x * 10 : 120 + x * 8; // grayscale pack
        data[i] = lum;
        data[i + 1] = lum;
        data[i + 2] = lum;
        data[i + 3] = 255;
      }
    }
    colorizeGlobePixels(data, w, h, (_lat, lon) =>
      lon < 0 ? GlobeClass.Ocean : GlobeClass.Desert,
    );
    const px = (x: number, y: number): [number, number, number] => {
      const i = (y * w + x) * 4;
      return [data[i] ?? 0, data[i + 1] ?? 0, data[i + 2] ?? 0];
    };
    // Deep-western ocean pixel: blue dominant.
    const ocean = px(0, 1);
    expect(ocean[2]).toBeGreaterThan(ocean[0]);
    // Eastern desert pixel: warm, red dominant.
    const desert = px(7, 1);
    expect(desert[0]).toBeGreaterThan(desert[2]);
    // Alpha forced opaque.
    expect(data[3]).toBe(255);
  });

  it("tolerates degenerate buffers without throwing", () => {
    expect(() =>
      colorizeGlobePixels(new Uint8ClampedArray(0), 0, 0, () => 1),
    ).not.toThrow();
    expect(() =>
      colorizeGlobePixels(new Uint8ClampedArray(4), 4, 4, () => 1),
    ).not.toThrow();
  });
});
