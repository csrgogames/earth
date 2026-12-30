// EARTH (web) - local ground patch (ENU metres) + sea water plane.
//
// The patch is a free-floating ENU grid centred on the current anchor.
// Heights come from TerrainSampler.groundHeightAt (pack base + procedural
// relief). Vertex colours are computed from the coarse land-cover class,
// elevation, slope and a moisture noise field, so region boundaries are
// softened by blending neighbouring classes instead of showing 28 km
// blocks. Because every height/colour is a pure function of lat/lon, the
// patch can be rebuilt at a new centre (as the player travels) without
// visible seams or swimming.

import {
  Color3,
  Mesh,
  Scene,
  StandardMaterial,
  VertexBuffer,
  VertexData,
} from "@babylonjs/core";
import { LocalTangentFrame } from "../geo/geodesy";
import { LandcoverClass, TerrainSampler, seabedShelfHeight } from "../geo/terrainSampler";
import { fbm, lerp, smoothstep } from "../util/noise";
import { ProceduralTextures } from "./proceduralTextures";

export interface GroundPaletteEntry {
  r: number;
  g: number;
  b: number;
}

/** sRGB-ish vertex colours per land-cover class (multiplied by detail map). */
const CLASS_COLORS: Record<number, [number, number, number]> = {
  [LandcoverClass.Ocean]: [0.42, 0.5, 0.42],
  [LandcoverClass.InlandWater]: [0.36, 0.4, 0.3],
  [LandcoverClass.Ice]: [0.92, 0.95, 0.98],
  [LandcoverClass.Desert]: [0.85, 0.7, 0.45],
  [LandcoverClass.Mountain]: [0.48, 0.44, 0.4],
  [LandcoverClass.Tundra]: [0.5, 0.56, 0.42],
  [LandcoverClass.Plain]: [0.44, 0.63, 0.33],
  [LandcoverClass.Plateau]: [0.6, 0.63, 0.37],
  [LandcoverClass.Lowland]: [0.36, 0.58, 0.31],
  [LandcoverClass.Wetland]: [0.36, 0.39, 0.29],
  [LandcoverClass.Valley]: [0.43, 0.62, 0.32],
  [LandcoverClass.Foothills]: [0.54, 0.58, 0.36],
  [LandcoverClass.Vegetated]: [0.33, 0.48, 0.25],
  [LandcoverClass.Unknown]: [0.5, 0.58, 0.36],
};

const ROCK: [number, number, number] = [0.47, 0.44, 0.4];
const SNOW: [number, number, number] = [0.94, 0.96, 0.99];
const SAND: [number, number, number] = [0.87, 0.76, 0.55];

function mixRgb(
  a: [number, number, number],
  b: [number, number, number],
  t: number,
): [number, number, number] {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
}

/** Blended class colour (neighbour classes contribute, softening blocks). */
function classColorAt(sampler: TerrainSampler, lat: number, lon: number): [number, number, number] {
  const d = 0.035;
  const centre = (CLASS_COLORS[sampler.classAt(lat, lon)] ?? CLASS_COLORS[0]) as [number, number, number];
  let r = centre[0] * 0.52;
  let g = centre[1] * 0.52;
  let b = centre[2] * 0.52;
  const neighbours: Array<[number, number]> = [
    [lat + d, lon],
    [lat - d, lon],
    [lat, lon + d],
    [lat, lon - d],
  ];
  for (const [nlat, nlon] of neighbours) {
    const c = (CLASS_COLORS[sampler.classAt(nlat, nlon)] ?? CLASS_COLORS[0]) as [number, number, number];
    r += c[0] * 0.12;
    g += c[1] * 0.12;
    b += c[2] * 0.12;
  }
  return [r, g, b];
}

export interface GroundPatch {
  mesh: Mesh;
  water: Mesh;
  dispose: () => void;
}

export interface GroundPatchOptions {
  /** Half-extent in metres (patch spans 2x this). */
  extentHalf: number;
  /** Grid segments per side (vertices = segments+1). */
  segments: number;
}

/**
 * Build (or rebuild) the ground patch for an anchor lat/lon. Positions are
 * ENU metres relative to the anchor: x = east, y = up (metres above the
 * ellipsoid ≈ sea level datum), z = -north. The caller keeps the mesh at
 * the scene origin and moves the anchor frame instead (floating origin).
 */
export function buildGroundPatch(
  scene: Scene,
  textures: ProceduralTextures,
  sampler: TerrainSampler,
  anchorLat: number,
  anchorLon: number,
  options: GroundPatchOptions,
): GroundPatch {
  const { extentHalf, segments } = options;
  const vertsPerSide = segments + 1;
  const step = (extentHalf * 2) / segments;
  const frame = new LocalTangentFrame(anchorLat, anchorLon, 0);

  const positions = new Float32Array(vertsPerSide * vertsPerSide * 3);
  const colors = new Float32Array(vertsPerSide * vertsPerSide * 4);
  const uvs = new Float32Array(vertsPerSide * vertsPerSide * 2);
  const heights = new Float32Array(vertsPerSide * vertsPerSide);

  for (let iz = 0; iz < vertsPerSide; iz++) {
    const north = extentHalf - iz * step; // iz 0 = north edge
    for (let ix = 0; ix < vertsPerSide; ix++) {
      const east = -extentHalf + ix * step;
      const geo = frame.localToGeodetic(east, north, 0);
      let h = sampler.groundHeightAt(geo.latitude, geo.longitude);
      // Ocean floors: compress the pack's deep depth-classes onto a local
      // shelf so the seabed stays near the surface the player wades in
      // (sampler truth is unchanged; see seabedShelfHeight).
      if (h < 0 && sampler.classAt(geo.latitude, geo.longitude) === LandcoverClass.Ocean) {
        h = seabedShelfHeight(h);
      }
      const idx = (iz * vertsPerSide + ix) * 3;
      positions[idx] = east;
      positions[idx + 1] = h;
      positions[idx + 2] = -north;
      heights[iz * vertsPerSide + ix] = h;
      const uvIdx = (iz * vertsPerSide + ix) * 2;
      uvs[uvIdx] = ix / segments;
      uvs[uvIdx + 1] = iz / segments;
    }
  }

  // Vertex colours need slope: finite differences on the height grid.
  for (let iz = 0; iz < vertsPerSide; iz++) {
    const north = extentHalf - iz * step;
    for (let ix = 0; ix < vertsPerSide; ix++) {
      const east = -extentHalf + ix * step;
      const geo = frame.localToGeodetic(east, north, 0);
      const lat = geo.latitude;
      const lon = geo.longitude;
      const h = heights[iz * vertsPerSide + ix] as number;
      const hx0 = heights[iz * vertsPerSide + Math.max(0, ix - 1)] as number;
      const hx1 = heights[iz * vertsPerSide + Math.min(segments, ix + 1)] as number;
      const hz0 = heights[Math.max(0, iz - 1) * vertsPerSide + ix] as number;
      const hz1 = heights[Math.min(segments, iz + 1) * vertsPerSide + ix] as number;
      const slopeX = (hx1 - hx0) / (2 * step);
      const slopeZ = (hz1 - hz0) / (2 * step);
      const slope = Math.sqrt(slopeX * slopeX + slopeZ * slopeZ);

      let col = classColorAt(sampler, lat, lon);

      // Rock on steeps.
      const rockT = smoothstep(0.45, 1.1, slope);
      if (rockT > 0) {
        col = mixRgb(col, ROCK, rockT * 0.9);
      }
      // Altitude rock + snow; polar snowline drops with latitude.
      const snowLine = 3400 - Math.max(0, Math.abs(lat) - 52) * 85;
      const altRock = smoothstep(1900, 2900, h) * 0.55;
      col = mixRgb(col, ROCK, altRock);
      const snowT = smoothstep(snowLine - 500, snowLine + 300, h + slope * -260);
      col = mixRgb(col, SNOW, Math.min(1, snowT) * (1 - rockT * 0.45));
      // Beach strip just above the waterline (not on ice sheets).
      const cls = sampler.classAt(lat, lon);
      if (cls !== LandcoverClass.Ice && Math.abs(lat) < 58) {
        const beachT = smoothstep(2.6, 0.5, h) * smoothness(h);
        col = mixRgb(col, SAND, beachT * 0.85);
      }
      // Underwater floor darkens with depth.
      if (h < 0) {
        const depthT = Math.min(1, -h / 60);
        col = mixRgb(col, [0.16, 0.26, 0.24], depthT);
      }
      // Moisture/patchiness variation (~350 m cells, world-stable).
      const patch = fbm(lon, lat, 4711, 3, 270, 270 * 360);
      const shade = 0.9 + patch * 0.2;
      const ci = (iz * vertsPerSide + ix) * 4;
      colors[ci] = clamp01(col[0] * shade);
      colors[ci + 1] = clamp01(col[1] * shade);
      colors[ci + 2] = clamp01(col[2] * shade);
      colors[ci + 3] = 1;
    }
  }

  function smoothness(h: number): number {
    return smoothstep(-0.6, 0.4, h);
  }

  const indices: number[] = [];
  for (let iz = 0; iz < segments; iz++) {
    for (let ix = 0; ix < segments; ix++) {
      const a = iz * vertsPerSide + ix; // north-west in ENU layout
      const b = a + 1; // north-east
      const c = a + vertsPerSide; // south-west
      const d = c + 1; // south-east
      // Winding derived from Babylon's own ground builder for THIS layout
      // (builder rows run +Z -> -Z; ours run -Z -> +Z because iz 0 is the
      // north edge at z=-extent): builder (d,b,a),(c,d,a) maps to (b,d,c),
      // (a,b,c) here. Verified against the builder source.
      indices.push(b, d, c, a, b, c);
    }
  }

  const normals = computeVertexNormals(positions, indices);

  const vertexData = new VertexData();
  vertexData.positions = positions;
  vertexData.normals = normals;
  vertexData.colors = colors;
  vertexData.uvs = uvs;
  vertexData.indices = indices;

  const material = new StandardMaterial("earth-ground-mat", scene);
  material.diffuseTexture = textures.groundDetail;
  textures.groundDetail.uScale = (extentHalf * 2) / 12;
  textures.groundDetail.vScale = (extentHalf * 2) / 12;
  material.bumpTexture = textures.groundDetail;
  material.specularColor = new Color3(0.05, 0.05, 0.05);
  material.diffuseColor = new Color3(1, 1, 1);

  const mesh = new Mesh("earth-ground", scene);
  vertexData.applyToMesh(mesh, true);
  mesh.material = material;
  mesh.useVertexColors = true;
  mesh.receiveShadows = true;
  mesh.isPickable = false;
  mesh.freezeWorldMatrix();

  // --- water plane at sea level -------------------------------------------
  const waterMat = new StandardMaterial("earth-water-mat", scene);
  waterMat.diffuseTexture = textures.waterRipple;
  textures.waterRipple.uScale = 420;
  textures.waterRipple.vScale = 420;
  waterMat.bumpTexture = textures.waterRipple;
  waterMat.diffuseColor = new Color3(0.045, 0.2, 0.3);
  waterMat.specularColor = new Color3(0.85, 0.88, 0.9);
  waterMat.specularPower = 160;
  waterMat.alpha = 0.9;
  // Double-sided so the surface still renders when the camera dips just
  // under it while wading (Babylon flips normals for back faces).
  waterMat.sideOrientation = VertexData.DOUBLESIDE;

  const water = Mesh.CreateDisc("earth-water", extentHalf * 2.1, 48, scene, false);
  // Disc is built in XY facing +Z. Empirically (live probe): rotation.x =
  // -PI/2 lays it facing DOWN (backface-culled from above — the sea surface
  // never rendered; the "water" in baseline shots was the seabed shelf).
  // +PI/2 faces +Y.
  water.rotation.x = Math.PI / 2;
  water.material = waterMat;
  water.isPickable = false;
  water.freezeWorldMatrix();
  water.position.y = 0;

  return {
    mesh,
    water,
    dispose: () => {
      mesh.dispose();
      water.dispose();
      material.dispose();
      waterMat.dispose();
    },
  };
}

/** Animate the water ripple (called per frame with elapsed seconds). */
export function animateWater(textures: ProceduralTextures, tSeconds: number): void {
  textures.waterRipple.uOffset = (tSeconds * 0.008) % 1;
  textures.waterRipple.vOffset = (tSeconds * 0.005) % 1;
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

/** Smooth per-vertex normals from the index buffer (Babylon LH winding). */
export function computeVertexNormals(
  positions: Float32Array,
  indices: number[] | Uint32Array,
): Float32Array {
  const normals = new Float32Array(positions.length);
  const comp = (i: number): number => positions[i] as number;
  for (let f = 0; f < indices.length; f += 3) {
    const i0 = (indices[f] as number) * 3;
    const i1 = (indices[f + 1] as number) * 3;
    const i2 = (indices[f + 2] as number) * 3;
    const ax = comp(i0);
    const ay = comp(i0 + 1);
    const az = comp(i0 + 2);
    const e1x = comp(i1) - ax;
    const e1y = comp(i1 + 1) - ay;
    const e1z = comp(i1 + 2) - az;
    const e2x = comp(i2) - ax;
    const e2y = comp(i2 + 1) - ay;
    const e2z = comp(i2 + 2) - az;
    // Babylon front faces wind clockwise seen from the normal side, so the
    // algebraic cross (e1 x e2) points INTO the surface; negate to get the
    // outward (up) normal that lighting expects.
    const nx = -(e1y * e2z - e1z * e2y);
    const ny = -(e1z * e2x - e1x * e2z);
    const nz = -(e1x * e2y - e1y * e2x);
    for (const i of [i0, i1, i2]) {
      normals[i] = (normals[i] as number) + nx;
      normals[i + 1] = (normals[i + 1] as number) + ny;
      normals[i + 2] = (normals[i + 2] as number) + nz;
    }
  }
  for (let i = 0; i < normals.length; i += 3) {
    const nx = normals[i] as number;
    const ny = normals[i + 1] as number;
    const nz = normals[i + 2] as number;
    const len = Math.hypot(nx, ny, nz);
    if (len > 0) {
      normals[i] = nx / len;
      normals[i + 1] = ny / len;
      normals[i + 2] = nz / len;
    } else {
      normals[i + 1] = 1;
    }
  }
  return normals;
}
