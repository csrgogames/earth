// EARTH (web) - biome profiles: species mix + understory densities from
// shipped data (land-cover class, latitude, altitude, moisture field).
// Pure functions of (class, lat, height, moisture) so ecology is unit
// testable in Node without Babylon. Placement lives in vegetation.ts.

import { LandcoverClass } from "../geo/terrainSampler";
import { fbm } from "../util/noise";

/** Moisture field seed shared with ground.ts vertex patchiness. */
const MOISTURE_SEED = 4711;
export function moistureAt(lat: number, lon: number): number {
  return fbm(lon, lat, MOISTURE_SEED, 3, 270, 270 * 360);
}

export type SpeciesId = "oak" | "birch" | "pine" | "palm" | "acacia";

export interface BiomeProfile {
  weights: Partial<Record<SpeciesId, number>>;
  treeMul: number;
  fern: number;
  flower: number;
  log: number;
  dryBush: number; // 0..1 chance a bush uses the dry shrub variant
}


/**
 * Ecological profile for a point: species mix + understory densities from
 * land-cover class, latitude band (tropical / temperate / boreal), altitude
 * and moisture. Pure + exported for tests.
 */
export function biomeProfileAt(
  cls: number,
  lat: number,
  h: number,
  moisture: number,
): BiomeProfile {
  const absLat = Math.abs(lat);
  const tropical = absLat < 23.5;
  const boreal = absLat >= 55 || h > 2000;
  const none: BiomeProfile = {
    weights: {},
    treeMul: 0,
    fern: 0,
    flower: 0,
    log: 0,
    dryBush: 0,
  };
  const temperateForest: BiomeProfile = {
    weights: { oak: 0.5, birch: 0.28, pine: 0.22 },
    treeMul: 1,
    fern: 0.55,
    flower: 0.3,
    log: 0.07,
    dryBush: 0,
  };
  let p: BiomeProfile;
  switch (cls) {
    case LandcoverClass.Vegetated:
    case LandcoverClass.Lowland:
    case LandcoverClass.Valley:
      if (boreal) {
        p = { weights: { pine: 0.78, birch: 0.22 }, treeMul: 0.9, fern: 0.18, flower: 0.12, log: 0.1, dryBush: 0 };
      } else if (tropical) {
        // Equatorial + moist tropics are rainforest regardless of the
        // coarse moisture noise; only clearly dry tropics go savanna.
        const lush = moisture > 0.32 || absLat < 15;
        p = lush
          ? { weights: { oak: 0.5, palm: 0.38, birch: 0.12 }, treeMul: 1.25, fern: 0.6, flower: 0.12, log: 0.05, dryBush: 0 }
          : { weights: { acacia: 0.45, oak: 0.35, palm: 0.2 }, treeMul: 0.7, fern: 0.15, flower: 0.08, log: 0.02, dryBush: 0.45 };
      } else {
        p = { ...temperateForest, weights: { ...temperateForest.weights } };
      }
      break;
    case LandcoverClass.Plain:
      if (boreal) {
        p = { weights: { pine: 0.7, birch: 0.3 }, treeMul: 0.4, fern: 0.1, flower: 0.2, log: 0.04, dryBush: 0.1 };
      } else if (tropical && moisture < 0.48) {
        // Savanna: umbrella acacias over dry grassland.
        p = { weights: { acacia: 0.55, oak: 0.25, palm: 0.2 }, treeMul: 0.5, fern: 0.04, flower: 0.22, log: 0.01, dryBush: 0.55 };
      } else {
        p = { weights: { oak: 0.4, birch: 0.2, pine: 0.15, acacia: 0.25 }, treeMul: 0.45, fern: 0.12, flower: 0.3, log: 0.03, dryBush: 0.25 };
      }
      break;
    case LandcoverClass.Plateau:
      p = tropical
        ? { weights: { acacia: 0.45, oak: 0.4, palm: 0.15 }, treeMul: 0.45, fern: 0.12, flower: 0.16, log: 0.02, dryBush: 0.55 }
        : { weights: { oak: 0.35, pine: 0.35, birch: 0.3 }, treeMul: 0.8, fern: 0.25, flower: 0.2, log: 0.04, dryBush: 0.15 };
      break;
    case LandcoverClass.Foothills:
      p = { weights: { oak: 0.45, pine: 0.35, birch: 0.2 }, treeMul: 0.95, fern: 0.35, flower: 0.2, log: 0.06, dryBush: 0.05 };
      break;
    case LandcoverClass.Mountain:
      if (h > 2500) {
        p = { ...none };
      } else if (h > 1800) {
        p = { weights: { pine: 0.8, oak: 0.2 }, treeMul: 0.35, fern: 0.05, flower: 0.1, log: 0.02, dryBush: 0.1 };
      } else {
        p = { weights: { oak: 0.4, pine: 0.55, birch: 0.05 }, treeMul: 0.75, fern: 0.12, flower: 0.12, log: 0.04, dryBush: 0.05 };
      }
      break;
    case LandcoverClass.Tundra:
      p =
        absLat > 58 || h > 1400
          ? { weights: { pine: 0.85, birch: 0.15 }, treeMul: 0.3, fern: 0.08, flower: 0.18, log: 0.03, dryBush: 0.1 }
          : { ...temperateForest, treeMul: 0.6 };
      break;
    case LandcoverClass.Wetland:
      p = tropical
        ? { weights: { palm: 0.4, oak: 0.5, birch: 0.1 }, treeMul: 0.7, fern: 0.3, flower: 0.08, log: 0.03, dryBush: 0 }
        : { weights: { oak: 0.55, birch: 0.25, pine: 0.2 }, treeMul: 0.75, fern: 0.45, flower: 0.12, log: 0.05, dryBush: 0 };
      break;
    case LandcoverClass.Desert:
      p = { weights: tropical ? { acacia: 1 } : {}, treeMul: 0.12, fern: 0, flower: 0.05, log: 0, dryBush: 1 };
      break;
    case LandcoverClass.Ice:
    case LandcoverClass.Ocean:
    case LandcoverClass.InlandWater:
      p = { ...none };
      break;
    default:
      p = { ...temperateForest, treeMul: 0.7 };
      break;
  }
  // Altitude overrides: treeline thins to pine, then bare rock/snow.
  if (h > 2700) {
    return { ...none };
  }
  if (h > 2200) {
    return { weights: { pine: 1 }, treeMul: Math.min(p.treeMul, 0.35), fern: 0, flower: 0.04, log: 0, dryBush: 0.2 };
  }
  return p;
}

