// EARTH (web) - colourise the grayscale globe imagery from land-cover classes.
//
// The shipped Natural Earth imagery pack is pure grayscale shaded relief
// (verified: sampled tiles have R=G=B everywhere, saturation 0). A canvas
// `saturate()` filter cannot invent colour from grey, so the globe rendered
// as a white/grey “hillshade” ball. Instead: keep the pack luminance as
// relief shading, and tint every pixel by the class of our own land-cover
// grid (the same 1440x720 raster ground mode samples): ocean blues, desert
// sand, forest greens, ice white. Geography comes from shipped data; the
// palette is a presentation choice, like a wall-map colour ramp.
//
// Class ids mirror LandcoverClass in geo/terrainSampler (frozen by the
// shipped landcover.png encoding). This module is Babylon-free so the
// palette maths is unit-testable in Node.

/** Land-cover class ids (mirror of LandcoverClass in geo/terrainSampler). */
export const GlobeClass = {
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

export interface GlobeRgb {
  r: number;
  g: number;
  b: number;
}

function clamp255(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

/** Relief shading multiplier: pack luminance 0..255 -> 0.45..1.10. */
export function reliefShade(luminance: number): number {
  const t = Math.min(1, Math.max(0, luminance / 255));
  return 0.45 + 0.65 * t;
}

/** Unshaded palette colour per land-cover class (ocean handled separately). */
export function baseColorForClass(classId: number): GlobeRgb {
  switch (classId) {
    case GlobeClass.Ice:
      return { r: 233, g: 241, b: 248 };
    case GlobeClass.Desert:
      return { r: 216, g: 180, b: 112 };
    case GlobeClass.Mountain:
      return { r: 152, g: 140, b: 126 };
    case GlobeClass.Tundra:
      return { r: 170, g: 178, b: 152 };
    case GlobeClass.Plain:
      return { r: 124, g: 170, b: 94 };
    case GlobeClass.Plateau:
      return { r: 170, g: 160, b: 110 };
    case GlobeClass.Lowland:
      return { r: 98, g: 152, b: 80 };
    case GlobeClass.Wetland:
      return { r: 94, g: 140, b: 112 };
    case GlobeClass.Valley:
      return { r: 112, g: 162, b: 90 };
    case GlobeClass.Foothills:
      return { r: 130, g: 154, b: 96 };
    case GlobeClass.Vegetated:
      return { r: 76, g: 134, b: 68 };
    case GlobeClass.InlandWater:
      return { r: 52, g: 112, b: 166 };
    case GlobeClass.Ocean:
      return { r: 26, g: 84, b: 142 };
    default:
      return { r: 128, g: 128, b: 128 };
  }
}

const OCEAN_DEEP: GlobeRgb = { r: 8, g: 52, b: 102 };
const OCEAN_SHALLOW: GlobeRgb = { r: 46, g: 118, b: 178 };
const WATER_DEEP: GlobeRgb = { r: 34, g: 96, b: 152 };
const WATER_SHALLOW: GlobeRgb = { r: 88, g: 154, b: 200 };

/**
 * Final RGB for one globe pixel: palette colour from the land-cover class,
 * shaded by the pack relief luminance. Oceans use a depth ramp driven by
 * the same luminance (dark deep water -> lighter shelves).
 */
export function globeColorFor(classId: number, luminance: number): GlobeRgb {
  const t = Math.min(1, Math.max(0, luminance / 255));
  if (classId === GlobeClass.Ocean || classId === GlobeClass.InlandWater) {
    const deep = classId === GlobeClass.Ocean ? OCEAN_DEEP : WATER_DEEP;
    const shallow =
      classId === GlobeClass.Ocean ? OCEAN_SHALLOW : WATER_SHALLOW;
    return {
      r: clamp255(deep.r + (shallow.r - deep.r) * t),
      g: clamp255(deep.g + (shallow.g - deep.g) * t),
      b: clamp255(deep.b + (shallow.b - deep.b) * t),
    };
  }
  const base = baseColorForClass(classId);
  const shade = reliefShade(luminance);
  return {
    r: clamp255(base.r * shade),
    g: clamp255(base.g * shade),
    b: clamp255(base.b * shade),
  };
}

/**
 * Colourise an RGBA pixel buffer in place. Canvas convention matches
 * buildGlobeCanvas: row 0 = north pole, column 0 = lon -180. `sampleClass`
 * is called once per pixel with (latDeg, lonDeg) at the pixel centre.
 * A single 3x3 box blur afterwards softens the 0.25-degree class blocks
 * (horizontal wrap keeps the lon seam smooth; relief detail survives
 * because neighbouring relief pixels share classes mostly).
 */
export function colorizeGlobePixels(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  sampleClass: (latDeg: number, lonDeg: number) => number,
): void {
  if (width <= 0 || height <= 0 || data.length < width * height * 4) {
    return;
  }
  for (let y = 0; y < height; y++) {
    const lat = 90 - ((y + 0.5) / height) * 180;
    for (let x = 0; x < width; x++) {
      const lon = ((x + 0.5) / width) * 360 - 180;
      const i = (y * width + x) * 4;
      const luminance = ((data[i] ?? 0) + (data[i + 1] ?? 0) + (data[i + 2] ?? 0)) / 3;
      const c = globeColorFor(sampleClass(lat, lon), luminance);
      data[i] = c.r;
      data[i + 1] = c.g;
      data[i + 2] = c.b;
      data[i + 3] = 255;
    }
  }
  blurGlobePixels(data, width, height);
}

/** One 3x3 box-blur pass over RGB (alpha untouched), lon-wrapping. */
function blurGlobePixels(
  data: Uint8ClampedArray,
  width: number,
  height: number,
): void {
  const src = new Uint8ClampedArray(data);
  for (let y = 0; y < height; y++) {
    const yUp = Math.max(0, y - 1);
    const yDn = Math.min(height - 1, y + 1);
    for (let x = 0; x < width; x++) {
      const xL = (x - 1 + width) % width;
      const xR = (x + 1) % width;
      let r = 0;
      let g = 0;
      let b = 0;
      for (const yy of [yUp, y, yDn]) {
        const row = yy * width;
        for (const xx of [xL, x, xR]) {
          const j = (row + xx) * 4;
          r += src[j] ?? 0;
          g += src[j + 1] ?? 0;
          b += src[j + 2] ?? 0;
        }
      }
      const i = (y * width + x) * 4;
      data[i] = r / 9;
      data[i + 1] = g / 9;
      data[i + 2] = b / 9;
    }
  }
}

/**
 * Colourise a stitched globe canvas in place (browser entry point).
 * No-op when a 2D context is unavailable.
 */
export function colorizeGlobeCanvas(
  canvas: HTMLCanvasElement,
  sampleClass: (latDeg: number, lonDeg: number) => number,
): void {
  const ctx = canvas.getContext("2d");
  if (ctx === null) {
    return;
  }
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
  colorizeGlobePixels(image.data, image.width, image.height, sampleClass);
  ctx.putImageData(image, 0, 0);
}
