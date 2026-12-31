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
  MeshBuilder,
  PBRMaterial,
  Scene,
  StandardMaterial,
  Vector3,
  VertexBuffer,
  VertexData,
} from "@babylonjs/core";
import { LocalTangentFrame } from "../geo/geodesy";
import { LandcoverClass, TerrainSampler, seabedShelfHeight } from "../geo/terrainSampler";
import { fbm, lerp, mulberry32, smoothstep } from "../util/noise";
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
  [LandcoverClass.Desert]: [0.94, 0.76, 0.43],
  [LandcoverClass.Mountain]: [0.48, 0.44, 0.4],
  [LandcoverClass.Tundra]: [0.6, 0.66, 0.5],
  [LandcoverClass.Plain]: [0.56, 0.74, 0.42],
  [LandcoverClass.Plateau]: [0.68, 0.72, 0.46],
  [LandcoverClass.Lowland]: [0.5, 0.72, 0.42],
  [LandcoverClass.Wetland]: [0.36, 0.39, 0.29],
  [LandcoverClass.Valley]: [0.55, 0.73, 0.42],
  [LandcoverClass.Foothills]: [0.62, 0.68, 0.44],
  [LandcoverClass.Vegetated]: [0.47, 0.64, 0.35],
  [LandcoverClass.Unknown]: [0.58, 0.68, 0.44],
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
  /** Drifting ground-mist billboards (empty over oceans/deserts). */
  mist: Mesh[];
  /** Coarse continuation of the same height field out to the sky dome. */
  skirt: Mesh;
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

      // Fine patchiness (~75 m cells) breaks up colour bands; also breaks
      // the rock line so cliffs are not smoothstep-uniform.
      const patchFine = fbm(lon, lat, 4713, 2, 1440, 1440 * 360);
      // Rock on steeps (earlier onset, noise-broken edge).
      const rockT = smoothstep(0.38, 0.95, slope * (0.65 + patchFine * 0.7));
      if (rockT > 0) {
        col = mixRgb(col, ROCK, rockT * 0.92);
      }
      // Scree apron just below the rock line.
      const screeT = smoothstep(0.18, 0.42, slope) * (1 - rockT);
      if (screeT > 0) {
        col = mixRgb(col, [0.56, 0.52, 0.46], screeT * 0.35);
      }
      // Altitude rock + snow; polar snowline drops with latitude.
      const snowLine = 3400 - Math.max(0, Math.abs(lat) - 52) * 85;
      const altRock = smoothstep(1900, 2900, h) * 0.55;
      col = mixRgb(col, ROCK, altRock);
      const snowT = smoothstep(snowLine - 500, snowLine + 300, h + slope * -260);
      col = mixRgb(col, SNOW, Math.min(1, snowT) * (1 - rockT * 0.45));
      // High-altitude desaturation toward bare rock even under the snowline.
      const altFade = smoothstep(1200, 2600, h) * 0.22;
      col = mixRgb(col, ROCK, altFade * (1 - Math.min(1, snowT)));
      // Beach strip just above the waterline (not on ice sheets).
      const cls = sampler.classAt(lat, lon);
      if (cls !== LandcoverClass.Ice && Math.abs(lat) < 58) {
        const beachT = smoothstep(2.6, 0.5, h) * smoothness(h);
        col = mixRgb(col, SAND, beachT * 0.85);
      }
      // Wet shoreline band: dark saturated soil just above the waterline.
      if (cls !== LandcoverClass.Ice) {
        const wetT = smoothstep(1.4, 0.15, h) * smoothness(h);
        if (wetT > 0) {
          col = mixRgb(col, [0.2, 0.17, 0.12], wetT * 0.55);
        }
      }
      // Leaf-litter mulch under forest (fine patch noise breaks the edge).
      if (
        cls === LandcoverClass.Vegetated ||
        cls === LandcoverClass.Lowland ||
        cls === LandcoverClass.Valley
      ) {
        const litterT = smoothstep(0.58, 0.8, patchFine) * (1 - rockT) * 0.45;
        if (litterT > 0) {
          col = mixRgb(col, [0.36, 0.28, 0.16], litterT);
        }
      }
      // Shallow gravel bed just below the surface (visible through water).
      if (h < 0.1 && h > -3.2) {
        const gravelT = smoothstep(-3.2, -0.2, h) * 0.55;
        col = mixRgb(col, [0.47, 0.44, 0.37], gravelT);
      }
      // Underwater floor darkens with depth.
      if (h < 0) {
        const depthT = Math.min(1, -h / 60);
        col = mixRgb(col, [0.16, 0.26, 0.24], depthT);
      }
      // Moisture/patchiness variation (~400 m cells, world-stable): wider
      // value range plus a dry/warm hue shift where the moisture field is low.
      const patch = fbm(lon, lat, 4711, 3, 270, 270 * 360);
      const dry = 1 - patch;
      col = mixRgb(col, [col[0] * 1.07, col[1] * 0.98, col[2] * 0.8], dry * 0.32);
      const shade = 0.84 + patch * 0.3 + (patchFine - 0.5) * 0.12;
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

  // PBR terrain: dielectric rock/soil/grass (metallic 0), rough, with the
  // procedural micro-detail as albedo multiplied by enriched vertex colours
  // and as bump. Vertex colours multiply albedo in PBR (verified in QA
  // round m2); if a future Babylon drops that, colours vanish visibly.
  const material = new PBRMaterial("earth-ground-mat", scene);
  // Class-aware detail: the forest-floor tile reads as green confetti on
  // sand and dirt on snow (diag48 desert audit). Patch-centre class picks
  // the neutral sand/snow tiles where they belong.
  const centreCls = sampler.classAt(anchorLat, anchorLon);
  material.albedoTexture =
    centreCls === LandcoverClass.Desert
      ? textures.sandFloor
      : centreCls === LandcoverClass.Ice
        ? textures.snowFloor
        : textures.forestFloor;
  const floorRepeat = (extentHalf * 2) / 9;
  for (const t of [textures.forestFloor, textures.sandFloor, textures.snowFloor]) {
    t.uScale = floorRepeat;
    t.vScale = floorRepeat;
  }
  // No bump map: Babylon 8 bump strength is fixed, and full-strength bump
  // over the detailed albedo read as mud. Roughness variation carries the
  // micro-surface instead.
  textures.forestFloorBump.uScale = floorRepeat;
  textures.forestFloorBump.vScale = floorRepeat;
  material.microSurfaceTexture = textures.forestFloorBump;
  material.metallic = 0;
  material.roughness = 1.0;
  material.albedoColor = new Color3(1, 1, 1);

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
  textures.waterRipple.uScale = 110;
  textures.waterRipple.vScale = 110;
  waterMat.diffuseColor = new Color3(0.05, 0.24, 0.33);
  waterMat.specularColor = new Color3(0.85, 0.92, 1.0);
  waterMat.specularPower = 260;
  waterMat.emissiveColor = new Color3(0.008, 0.02, 0.03);
  textures.waterRipple.anisotropicFilteringLevel = 8;
  waterMat.alpha = 0.86;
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

  // --- distant skirt -------------------------------------------------------
  // Coarse grid over the SAME height function, dropped 0.3 m under the main
  // patch near the seam (z-fight avoidance) and rising to flush beyond it.
  // Out at the dome the denser daytime fog melts its edge: no hard horizon
  // line (baseline audit D4). Shares the terrain PBR material.
  const skirtOuter = Math.max(3200, extentHalf * 1.45);
  const skirtSeg = 44;
  const skirtVerts = skirtSeg + 1;
  const skirtStep = (skirtOuter * 2) / skirtSeg;
  const sPos = new Float32Array(skirtVerts * skirtVerts * 3);
  const sCol = new Float32Array(skirtVerts * skirtVerts * 4);
  const sUv = new Float32Array(skirtVerts * skirtVerts * 2);
  const sH = new Float32Array(skirtVerts * skirtVerts);
  for (let iz = 0; iz < skirtVerts; iz++) {
    const north = skirtOuter - iz * skirtStep;
    for (let ix = 0; ix < skirtVerts; ix++) {
      const east = -skirtOuter + ix * skirtStep;
      const geo = frame.localToGeodetic(east, north, 0);
      let h = sampler.groundHeightAt(geo.latitude, geo.longitude);
      if (h < 0 && sampler.classAt(geo.latitude, geo.longitude) === LandcoverClass.Ocean) {
        h = seabedShelfHeight(h);
      }
      const edge = Math.max(Math.abs(east), Math.abs(north));
      // Dropped well under the main patch inside its extent: the skirt's
      // coarse grid poked through between main vertices where micro-relief
      // curvature is high (QA round m2 artefacts). Ramp out to flush.
      const drop = -3.5 * (1 - smoothstep(extentHalf * 0.98, extentHalf * 1.3, edge));
      const vi = iz * skirtVerts + ix;
      sH[vi] = h + drop;
      sPos[vi * 3] = east;
      sPos[vi * 3 + 1] = h + drop;
      sPos[vi * 3 + 2] = -north;
      // World-scaled UVs so the detail texture matches the main patch scale.
      sUv[vi * 2] = 0.5 + east / (extentHalf * 2);
      sUv[vi * 2 + 1] = 0.5 + north / (extentHalf * 2);
    }
  }
  for (let iz = 0; iz < skirtVerts; iz++) {
    const north = skirtOuter - iz * skirtStep;
    for (let ix = 0; ix < skirtVerts; ix++) {
      const east = -skirtOuter + ix * skirtStep;
      const geo = frame.localToGeodetic(east, north, 0);
      const lat = geo.latitude;
      const lon = geo.longitude;
      const vi = iz * skirtVerts + ix;
      const h = sH[vi] as number;
      const hx0 = sH[vi - (ix > 0 ? 1 : 0)] as number;
      const hx1 = sH[vi + (ix < skirtSeg ? 1 : 0)] as number;
      const hz0 = sH[Math.max(0, iz - 1) * skirtVerts + ix] as number;
      const hz1 = sH[Math.min(skirtSeg, iz + 1) * skirtVerts + ix] as number;
      const slope = Math.hypot(
        (hx1 - hx0) / (2 * skirtStep),
        (hz1 - hz0) / (2 * skirtStep),
      );
      let col = classColorAt(sampler, lat, lon);
      // Coarse-grid slopes alias micro-relief; damp for colour purposes.
      const rockT = smoothstep(0.35, 0.9, slope * 0.55);
      col = mixRgb(col, ROCK, rockT * 0.9);
      col = mixRgb(col, ROCK, smoothstep(1900, 2900, h) * 0.5);
      const snowLine = 3400 - Math.max(0, Math.abs(lat) - 52) * 85;
      const snowT = smoothstep(snowLine - 500, snowLine + 300, h - slope * 260);
      col = mixRgb(col, SNOW, Math.min(1, snowT) * (1 - rockT * 0.45));
      if (h < 0) {
        col = mixRgb(col, [0.16, 0.26, 0.24], Math.min(1, -h / 60));
      }
      // Same moisture field as the main patch so the seam does not step.
      const patchS = fbm(lon, lat, 4711, 3, 270, 270 * 360);
      const shadeS = 0.84 + patchS * 0.3;
      col = [col[0] * shadeS, col[1] * shadeS, col[2] * shadeS];
      const ci = vi * 4;
      sCol[ci] = clamp01(col[0]);
      sCol[ci + 1] = clamp01(col[1]);
      sCol[ci + 2] = clamp01(col[2]);
      sCol[ci + 3] = 1;
    }
  }
  const sIdx: number[] = [];
  for (let iz = 0; iz < skirtSeg; iz++) {
    for (let ix = 0; ix < skirtSeg; ix++) {
      const a = iz * skirtVerts + ix;
      const b = a + 1;
      const c = a + skirtVerts;
      const d = c + 1;
      sIdx.push(b, d, c, a, b, c);
    }
  }
  const skirtData = new VertexData();
  skirtData.positions = sPos;
  skirtData.normals = computeVertexNormals(sPos, sIdx);
  skirtData.colors = sCol;
  skirtData.uvs = sUv;
  skirtData.indices = sIdx;
  const skirt = new Mesh("earth-ground-skirt", scene);
  skirtData.applyToMesh(skirt, true);
  skirt.material = material;
  skirt.useVertexColors = true;
  skirt.receiveShadows = true;
  skirt.isPickable = false;
  skirt.freezeWorldMatrix();

  // --- drifting ground mist --------------------------------------------------
  // Soft billboards hugging low ground near the anchor (forests, wetlands,
  // valleys). Lit by the scene lights, so they dim naturally at night. A
  // seeded scatter keeps rebuilds stable-looking; animateMist() drifts them.
  const mist: Mesh[] = [];
  let mistMat: StandardMaterial | null = null;
  const anchorCls = sampler.classAt(anchorLat, anchorLon);
  const mistClasses: number[] = [
    LandcoverClass.Vegetated,
    LandcoverClass.Lowland,
    LandcoverClass.Valley,
    LandcoverClass.Wetland,
    LandcoverClass.Plain,
    LandcoverClass.Unknown,
  ];
  if (mistClasses.includes(anchorCls)) {
    mistMat = new StandardMaterial("earth-mist-mat", scene);
    mistMat.diffuseTexture = textures.cloudPuff;
    mistMat.diffuseColor = new Color3(0.78, 0.82, 0.88);
    mistMat.specularColor = Color3.Black();
    mistMat.alpha = 0.13;
    mistMat.sideOrientation = VertexData.DOUBLESIDE;
    mistMat.disableLighting = false;
    const rand = mulberry32(2468);
    for (let i = 0; i < 12; i++) {
      const east = (rand() - 0.5) * extentHalf * 0.9;
      const north = (rand() - 0.5) * extentHalf * 0.9;
      const geo = frame.localToGeodetic(east, north, 0);
      const gh = sampler.groundHeightAt(geo.latitude, geo.longitude);
      if (gh < 0.2) {
        continue;
      }
      const w = 55 + rand() * 95;
      const m = MeshBuilder.CreatePlane(`earth-mist-${i}`, { width: w, height: w * 0.16 }, scene);
      m.material = mistMat;
      m.billboardMode = Mesh.BILLBOARDMODE_Y;
      m.isPickable = false;
      m.position = new Vector3(east, gh + 1.0 + rand() * 1.3, -north);
      m.metadata = { baseX: east, baseZ: -north, phase: rand() * Math.PI * 2 };
      mist.push(m);
    }
  }

  return {
    mesh,
    water,
    skirt,
    mist,
    dispose: () => {
      mesh.dispose();
      water.dispose();
      skirt.dispose();
      for (const m of mist) {
        m.dispose();
      }
      mistMat?.dispose();
      material.dispose();
      waterMat.dispose();
    },
  };
}

/** Drift the ground-mist billboards (called per frame with elapsed seconds). */
export function animateMist(patch: GroundPatch, tSeconds: number): void {
  for (const m of patch.mist) {
    const meta = m.metadata as { baseX: number; baseZ: number; phase: number };
    m.position.x = meta.baseX + Math.sin(tSeconds * 0.045 + meta.phase) * 7;
    m.position.z = meta.baseZ + Math.cos(tSeconds * 0.038 + meta.phase * 1.3) * 5;
  }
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
