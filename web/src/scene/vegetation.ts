// EARTH (web) - biome-driven procedural vegetation, rocks and logs.
//
// Rebuilt for the AAA visual-reconstruction pass. Placement is a pure
// function of absolute lat/lon grid cells (hash of cell indices), so plants
// stay planted under patch recentring. Ecology comes from data we actually
// ship: land-cover class (1440x720 raster), elevation + slope from the
// terrain sampler, latitude (temperature proxy) and a moisture noise field
// (same seed as the ground vertex-colour patchiness, so clearings in the
// ground colour match clearings in the trees).
//
// Five tree species (oak, birch, pine, palm, acacia) are built from
// displaced smooth-shaded geometry with bark/leaf PBR-detail materials and
// thin-instanced; understory layers (bushes, ferns, flowers, reeds, grass)
// are alpha cards refreshed around the player with a gentle CPU wind sway.
// Nothing grows on cliffs or in water; reeds fringe shorelines.

import {
  Color3,
  Matrix,
  Mesh,
  MeshBuilder,
  Quaternion,
  Scene,
  StandardMaterial,
  Vector3,
  VertexData,
} from "@babylonjs/core";
import { LocalTangentFrame } from "../geo/geodesy";
import { LandcoverClass, TerrainSampler } from "../geo/terrainSampler";
import { clamp01, fbm, hash2 } from "../util/noise";
import { computeVertexNormals } from "./ground";
import type { ProceduralTextures } from "./proceduralTextures";
import { biomeProfileAt, moistureAt, type SpeciesId } from "./biome";

export interface Obstacle {
  x: number;
  z: number;
  r: number;
}

export interface VegetationCounts {
  trees: number;
  rocks: number;
  bushes: number;
  grassBlades: number;
  ferns: number;
  flowers: number;
  reeds: number;
}

const TREE_CELL = 0.00014; // ~15.5 m
const ROCK_CELL = 0.0002; // ~22 m
const GRASS_CELL = 0.000032; // ~3.6 m
const FERN_CELL = 0.000045; // ~5 m
const FLOWER_CELL = 0.00004; // ~4.4 m
const REED_CELL = 0.00003; // ~3.3 m
const LOG_CELL = 0.00022; // ~24 m
const LOG_CAP = 60;

const TREE_DENSITY: Record<number, number> = {
  [LandcoverClass.Vegetated]: 0.68,
  [LandcoverClass.Lowland]: 0.8,
  [LandcoverClass.Valley]: 0.45,
  [LandcoverClass.Plain]: 0.09,
  [LandcoverClass.Plateau]: 0.13,
  [LandcoverClass.Foothills]: 0.22,
  [LandcoverClass.Mountain]: 0.12,
  [LandcoverClass.Tundra]: 0.05,
  [LandcoverClass.Wetland]: 0.4,
  [LandcoverClass.Desert]: 0.008,
  [LandcoverClass.Ice]: 0,
  [LandcoverClass.Ocean]: 0,
  [LandcoverClass.InlandWater]: 0,
  [LandcoverClass.Unknown]: 0.15,
};

const BUSH_DENSITY: Record<number, number> = {
  [LandcoverClass.Desert]: 0.22,
  [LandcoverClass.Plain]: 0.1,
  [LandcoverClass.Plateau]: 0.14,
  [LandcoverClass.Tundra]: 0.12,
  [LandcoverClass.Foothills]: 0.16,
  [LandcoverClass.Vegetated]: 0.08,
  [LandcoverClass.Lowland]: 0.06,
  [LandcoverClass.Mountain]: 0.06,
  [LandcoverClass.Wetland]: 0.1,
  [LandcoverClass.Unknown]: 0.08,
};

const ROCK_DENSITY: Record<number, number> = {
  [LandcoverClass.Mountain]: 0.3,
  [LandcoverClass.Desert]: 0.13,
  [LandcoverClass.Tundra]: 0.16,
  [LandcoverClass.Plateau]: 0.1,
  [LandcoverClass.Foothills]: 0.12,
  [LandcoverClass.Ice]: 0.08,
  [LandcoverClass.Plain]: 0.04,
  [LandcoverClass.Lowland]: 0.03,
  [LandcoverClass.Vegetated]: 0.05,
  [LandcoverClass.Unknown]: 0.08,
};

const GRASS_DENSITY: Record<number, number> = {
  [LandcoverClass.Plain]: 0.85,
  [LandcoverClass.Lowland]: 0.92,
  [LandcoverClass.Vegetated]: 0.5,
  [LandcoverClass.Plateau]: 0.62,
  [LandcoverClass.Valley]: 0.8,
  [LandcoverClass.Tundra]: 0.5,
  [LandcoverClass.Wetland]: 0.7,
  [LandcoverClass.Foothills]: 0.4,
  [LandcoverClass.Mountain]: 0.1,
  [LandcoverClass.Desert]: 0.05,
  [LandcoverClass.Ice]: 0,
  [LandcoverClass.Ocean]: 0,
  [LandcoverClass.InlandWater]: 0,
  [LandcoverClass.Unknown]: 0.4,
};

interface PartSpec {
  data: VertexData;
  matrix: Matrix;
  color: [number, number, number];
}

/** Merge transformed, vertex-coloured parts into one VertexData. */
function mergeParts(parts: PartSpec[]): VertexData {
  let vCount = 0;
  let iCount = 0;
  for (const p of parts) {
    vCount += p.data.positions?.length ? p.data.positions.length / 3 : 0;
    iCount += p.data.indices?.length ?? 0;
  }
  const positions = new Float32Array(vCount * 3);
  const uvs = new Float32Array(vCount * 2);
  const colors = new Float32Array(vCount * 4);
  const indices = new Uint32Array(iCount);
  let vo = 0;
  let io = 0;
  const tmp = Vector3.Zero();
  for (const part of parts) {
    const pos = part.data.positions as Float32Array;
    const uv = part.data.uvs as Float32Array;
    const idx = part.data.indices as Uint32Array;
    const n = pos.length / 3;
    for (let i = 0; i < n; i++) {
      tmp.set(pos[i * 3] as number, pos[i * 3 + 1] as number, pos[i * 3 + 2] as number);
      const t = Vector3.TransformCoordinates(tmp, part.matrix);
      positions[(vo + i) * 3] = t.x;
      positions[(vo + i) * 3 + 1] = t.y;
      positions[(vo + i) * 3 + 2] = t.z;
      uvs[(vo + i) * 2] = uv[i * 2] ?? 0;
      uvs[(vo + i) * 2 + 1] = uv[i * 2 + 1] ?? 0;
      colors[(vo + i) * 4] = part.color[0];
      colors[(vo + i) * 4 + 1] = part.color[1];
      colors[(vo + i) * 4 + 2] = part.color[2];
      colors[(vo + i) * 4 + 3] = 1;
    }
    for (let i = 0; i < idx.length; i++) {
      indices[io + i] = (idx[i] as number) + vo;
    }
    vo += n;
    io += idx.length;
  }
  const out = new VertexData();
  out.positions = positions;
  out.uvs = uvs;
  out.colors = colors;
  out.indices = indices;
  out.normals = computeVertexNormals(positions, Array.from(indices));
  return out;
}

/** Per-vertex colour jitter by position noise (breaks flat part colours). */
function jitterColors(data: VertexData, seed: number, amt = 0.13): VertexData {
  const pos = data.positions as Float32Array;
  const col = data.colors as Float32Array;
  for (let i = 0; i < pos.length; i += 3) {
    const n =
      fbm(
        (pos[i] as number) * 1.7 + (pos[i + 1] as number) * 0.9,
        (pos[i + 1] as number) * 1.3 + (pos[i + 2] as number) * 1.9,
        seed,
        3,
        1,
      ) -
      0.5;
    const f = 1 + n * 2 * amt;
    const vi = (i / 3) * 4;
    col[vi] = clamp01((col[vi] as number) * f);
    col[vi + 1] = clamp01((col[vi + 1] as number) * f);
    col[vi + 2] = clamp01((col[vi + 2] as number) * (1 + n * amt));
  }
  return data;
}

/** Displace vertices along their normals with world-direction noise. */
function displaced(
  scene: Scene,
  build: () => Mesh,
  amp: number,
  freq: number,
  seed: number,
): VertexData {
  const mesh = build();
  const data = VertexData.ExtractFromMesh(mesh, true);
  mesh.dispose();
  void scene;
  const pos = data.positions as Float32Array;
  const nor = data.normals as Float32Array;
  for (let i = 0; i < pos.length; i += 3) {
    const nx = nor[i] as number;
    const ny = nor[i + 1] as number;
    const nz = nor[i + 2] as number;
    const n =
      fbm(nx * freq + ny * 1.31, (ny + nz * 2.17) * freq, seed, 4, 1.0) - 0.5;
    const d = n * 2 * amp;
    pos[i] = (pos[i] as number) + nx * d;
    pos[i + 1] = (pos[i + 1] as number) + ny * d;
    pos[i + 2] = (pos[i + 2] as number) + nz * d;
  }
  if (data.indices) {
    data.normals = computeVertexNormals(pos, Array.from(data.indices));
  }
  return data;
}

function meshFromData(scene: Scene, name: string, data: VertexData, material: StandardMaterial): Mesh {
  const mesh = new Mesh(name, scene);
  data.applyToMesh(mesh, false);
  mesh.material = material;
  mesh.useVertexColors = true;
  return mesh;
}

function planeData(scene: Scene, w: number, h: number): VertexData {
  const m = MeshBuilder.CreatePlane("tmp-plane", { width: w, height: h }, scene);
  const d = VertexData.ExtractFromMesh(m, true);
  m.dispose();
  return d;
}

type Rgb = [number, number, number];

interface WindEntry {
  mesh: Mesh;
  base: { pos: Vector3; quat: Quaternion; scale: Vector3 }[];
  phase: Float32Array;
  amp: number;
}

interface SpeciesGeo {
  canopy: VertexData;
  trunk: VertexData;
}

function at(x: number, y: number, z: number, s = 1): Matrix {
  return Matrix.Compose(
    new Vector3(s, s, s),
    Quaternion.Identity(),
    new Vector3(x, y, z),
  );
}

export class VegetationField {
  obstacles: Obstacle[] = [];
  counts: VegetationCounts = {
    trees: 0,
    rocks: 0,
    bushes: 0,
    grassBlades: 0,
    ferns: 0,
    flowers: 0,
    reeds: 0,
  };

  private readonly scene: Scene;
  private readonly sampler: TerrainSampler;
  private readonly species: Record<SpeciesId, SpeciesGeo>;
  private readonly rockDataA: VertexData;
  private readonly rockDataB: VertexData;
  private readonly bushData: VertexData;
  private readonly bushDryData: VertexData;
  private readonly logData: VertexData;
  private readonly grassData: VertexData;
  private readonly fernData: VertexData;
  private readonly flowerData: VertexData;
  private readonly reedData: VertexData;
  private readonly treeMat: StandardMaterial;
  private readonly palmMat: StandardMaterial;
  private readonly barkMat: StandardMaterial;
  private readonly rockMat: StandardMaterial;
  private readonly bushMat: StandardMaterial;
  private readonly bushDryMat: StandardMaterial;
  private readonly grassMat: StandardMaterial;
  private readonly fernMat: StandardMaterial;
  private readonly flowerMat: StandardMaterial;
  private readonly reedMat: StandardMaterial;
  private spawned: Mesh[] = [];
  private nearMeshes: Mesh[] = [];
  private windEntries: WindEntry[] = [];
  private lastWindT = -1;
  private nearCentre = { lat: Number.NaN, lon: Number.NaN };

  constructor(scene: Scene, textures: ProceduralTextures, sampler: TerrainSampler) {
    this.scene = scene;
    this.sampler = sampler;

    // Materials (vertex colours multiply the detail texture).
    this.treeMat = new StandardMaterial("earth-tree-mat", scene);
    this.treeMat.diffuseTexture = textures.leafDetail;
    this.treeMat.bumpTexture = textures.leafDetail;
    this.treeMat.diffuseColor = new Color3(1, 1, 1);
    this.treeMat.specularColor = new Color3(0.04, 0.04, 0.04);
    this.treeMat.emissiveColor = new Color3(0.015, 0.028, 0.012);

    this.palmMat = new StandardMaterial("earth-palm-mat", scene);
    this.palmMat.diffuseTexture = textures.palmFrond;
    this.palmMat.diffuseColor = new Color3(1, 1, 1);
    this.palmMat.specularColor = Color3.Black();
    this.palmMat.alphaCutOff = 0.4;
    this.palmMat.sideOrientation = VertexData.DOUBLESIDE;
    this.palmMat.emissiveColor = new Color3(0.02, 0.035, 0.015);

    // Detail repeats: geometry UVs are 0..1 per part, so tile the detail
    // maps or bark streaks/leaf mottle stretch badly at close range.
    textures.barkDetail.uScale = 2;
    textures.barkDetail.vScale = 2.5;
    textures.leafDetail.uScale = 3;
    textures.leafDetail.vScale = 3;

    this.barkMat = new StandardMaterial("earth-bark-mat", scene);
    this.barkMat.diffuseTexture = textures.barkDetail;
    this.barkMat.bumpTexture = textures.barkDetail;
    this.barkMat.diffuseColor = new Color3(1, 1, 1);
    this.barkMat.specularColor = new Color3(0.02, 0.02, 0.02);

    this.rockMat = new StandardMaterial("earth-rock-mat", scene);
    this.rockMat.diffuseTexture = textures.rockDetail;
    this.rockMat.bumpTexture = textures.rockDetail;
    this.rockMat.diffuseColor = new Color3(1, 0.98, 0.95);
    this.rockMat.specularColor = new Color3(0.06, 0.06, 0.06);

    this.bushMat = new StandardMaterial("earth-bush-mat", scene);
    this.bushMat.diffuseTexture = textures.leafDetail;
    this.bushMat.bumpTexture = textures.leafDetail;
    this.bushMat.diffuseColor = new Color3(1, 1, 1);
    this.bushMat.specularColor = new Color3(0.03, 0.03, 0.03);

    this.bushDryMat = new StandardMaterial("earth-bush-dry-mat", scene);
    this.bushDryMat.diffuseTexture = textures.barkDetail;
    this.bushDryMat.diffuseColor = new Color3(1.05, 0.95, 0.8);
    this.bushDryMat.specularColor = new Color3(0.03, 0.03, 0.03);

    this.grassMat = new StandardMaterial("earth-grass-mat", scene);
    this.grassMat.diffuseTexture = textures.grassBlades;
    this.grassMat.diffuseColor = new Color3(0.75, 0.82, 0.6);
    this.grassMat.specularColor = Color3.Black();
    this.grassMat.alphaCutOff = 0.45;
    this.grassMat.sideOrientation = VertexData.DOUBLESIDE;
    this.grassMat.emissiveTexture = textures.grassBlades;
    this.grassMat.emissiveColor = new Color3(0.22, 0.27, 0.18);

    this.fernMat = new StandardMaterial("earth-fern-mat", scene);
    this.fernMat.diffuseTexture = textures.fernFrond;
    this.fernMat.diffuseColor = new Color3(0.92, 1.02, 0.86);
    this.fernMat.specularColor = Color3.Black();
    this.fernMat.alphaCutOff = 0.35;
    this.fernMat.sideOrientation = VertexData.DOUBLESIDE;
    this.fernMat.emissiveTexture = textures.fernFrond;
    this.fernMat.emissiveColor = new Color3(0.2, 0.25, 0.16);

    this.flowerMat = new StandardMaterial("earth-flower-mat", scene);
    this.flowerMat.diffuseTexture = textures.flowerSprig;
    this.flowerMat.diffuseColor = new Color3(1, 1, 1);
    this.flowerMat.specularColor = Color3.Black();
    this.flowerMat.alphaCutOff = 0.35;
    this.flowerMat.sideOrientation = VertexData.DOUBLESIDE;
    this.flowerMat.emissiveTexture = textures.flowerSprig;
    this.flowerMat.emissiveColor = new Color3(0.3, 0.3, 0.28);

    this.reedMat = new StandardMaterial("earth-reed-mat", scene);
    this.reedMat.diffuseTexture = textures.grassBlades;
    this.reedMat.diffuseColor = new Color3(0.85, 0.92, 0.72);
    this.reedMat.emissiveTexture = textures.grassBlades;
    this.reedMat.emissiveColor = new Color3(0.26, 0.32, 0.2);
    this.reedMat.specularColor = Color3.Black();
    this.reedMat.alphaCutOff = 0.45;
    this.reedMat.sideOrientation = VertexData.DOUBLESIDE;

    // --- geometry helpers ---------------------------------------------------
    const cylFor = (rTop: number, rBot: number, hgt: number, tess = 8): VertexData => {
      const m = MeshBuilder.CreateCylinder(
        "tmp-cyl",
        { diameterTop: rTop * 2, diameterBottom: rBot * 2, height: hgt, tessellation: tess },
        scene,
      );
      const d = VertexData.ExtractFromMesh(m, true);
      m.dispose();
      return d;
    };
    const limb = (
      from: Vector3,
      to: Vector3,
      r0: number,
      r1: number,
      color: Rgb,
    ): PartSpec => {
      const dir = to.subtract(from);
      const len = dir.length();
      dir.normalize();
      const axis = Vector3.Cross(new Vector3(0, 1, 0), dir);
      const quat =
        axis.length() > 1e-4
          ? Quaternion.RotationAxis(axis.normalize(), Math.acos(Math.min(1, Math.max(-1, dir.y))))
          : Quaternion.Identity();
      const mid = from.add(to).scale(0.5);
      return {
        data: cylFor(r1, r0, len),
        matrix: Matrix.Compose(new Vector3(1, 1, 1), quat, mid),
        color,
      };
    };
    const ballFor = (r: number, seed: number): VertexData =>
      displaced(
        scene,
        () =>
          MeshBuilder.CreateSphere(
            "tmp-ball",
            { diameter: r * 2, segments: 14 },
            scene,
          ),
        r * 0.26,
        3.5,
        seed,
      );
    const coneFor = (r: number, hgt: number, seed: number): VertexData =>
      displaced(
        scene,
        () =>
          MeshBuilder.CreateCylinder(
            "tmp-cone",
            { diameterTop: 0.02, diameterBottom: r * 2, height: hgt, tessellation: 10 },
            scene,
          ),
        r * 0.14,
        4,
        seed,
      );

    // --- oak: tall trunk, 4 limbs, layered heavy canopy ---------------------
    const oakTrunk = jitterColors(
      mergeParts([
        limb(new Vector3(0, -0.25, 0), new Vector3(0.12, 2.1, 0.05), 0.34, 0.24, [0.62, 0.52, 0.42]),
        limb(new Vector3(0.1, 1.9, 0.04), new Vector3(1.5, 3.3, 0.5), 0.15, 0.07, [0.58, 0.48, 0.39]),
        limb(new Vector3(0.1, 2.05, 0.05), new Vector3(-1.3, 3.45, -0.4), 0.14, 0.06, [0.6, 0.5, 0.41]),
        limb(new Vector3(0.12, 2.15, 0.05), new Vector3(0.3, 3.7, -0.9), 0.13, 0.06, [0.57, 0.47, 0.38]),
        limb(new Vector3(0.12, 2.2, 0.05), new Vector3(-0.4, 3.8, 0.8), 0.12, 0.05, [0.59, 0.49, 0.4]),
      ]),
      101,
    );
    const oakCanopy = jitterColors(
      mergeParts([
        { data: ballFor(1.9, 11), matrix: at(0.15, 4.35, 0), color: [0.41, 0.63, 0.33] },
        { data: ballFor(1.45, 12), matrix: at(1.35, 3.8, 0.45), color: [0.47, 0.68, 0.36] },
        { data: ballFor(1.35, 13), matrix: at(-1.25, 3.95, -0.35), color: [0.39, 0.6, 0.32] },
        { data: ballFor(1.15, 14), matrix: at(0.35, 5.25, -0.7), color: [0.5, 0.7, 0.39] },
        { data: ballFor(1.0, 15), matrix: at(-0.5, 4.9, 0.75), color: [0.45, 0.65, 0.35] },
        { data: ballFor(0.85, 16), matrix: at(0.9, 4.8, -0.9), color: [0.49, 0.69, 0.37] },
      ]),
      102,
    );

    // --- birch: pale slender trunk, light airy canopy -----------------------
    const birchTrunk = jitterColors(
      mergeParts([
        limb(new Vector3(0, -0.25, 0), new Vector3(-0.08, 2.6, 0), 0.17, 0.1, [0.84, 0.82, 0.76]),
        limb(new Vector3(-0.06, 2.2, 0), new Vector3(0.85, 3.15, 0.3), 0.07, 0.03, [0.8, 0.78, 0.72]),
        limb(new Vector3(-0.07, 2.45, 0), new Vector3(-0.8, 3.3, -0.25), 0.06, 0.03, [0.81, 0.79, 0.73]),
      ]),
      103,
    );
    const birchCanopy = jitterColors(
      mergeParts([
        { data: ballFor(1.35, 21), matrix: at(0, 3.55, 0), color: [0.52, 0.68, 0.36] },
        { data: ballFor(1.0, 22), matrix: at(0.8, 3.1, 0.3), color: [0.56, 0.71, 0.39] },
        { data: ballFor(0.95, 23), matrix: at(-0.75, 3.25, -0.3), color: [0.48, 0.64, 0.34] },
        { data: ballFor(0.75, 24), matrix: at(0.1, 4.3, 0.15), color: [0.58, 0.72, 0.42] },
      ]),
      104,
    );

    // --- pine: strong trunk, 5 drooping tiers -------------------------------
    const pineTrunk = jitterColors(
      mergeParts([
        limb(new Vector3(0, -0.25, 0), new Vector3(0.05, 3.4, 0), 0.2, 0.09, [0.55, 0.44, 0.34]),
      ]),
      105,
    );
    const pineTier = (
      r: number,
      hgt: number,
      y: number,
      seed: number,
      color: Rgb,
    ): PartSpec => ({
      data: coneFor(r, hgt, seed),
      matrix: Matrix.Compose(
        new Vector3(1, 0.82, 1),
        Quaternion.RotationAxis(new Vector3(0, 1, 0), seed),
        new Vector3(0.05, y, 0),
      ),
      color,
    });
    const pineCanopy = jitterColors(
      mergeParts([
        pineTier(1.7, 1.5, 2.5, 31, [0.36, 0.56, 0.38]),
        pineTier(1.45, 1.4, 3.35, 32, [0.38, 0.58, 0.4]),
        pineTier(1.18, 1.3, 4.15, 33, [0.4, 0.6, 0.41]),
        pineTier(0.88, 1.2, 4.9, 34, [0.42, 0.62, 0.43]),
        pineTier(0.55, 1.1, 5.6, 35, [0.44, 0.64, 0.45]),
      ]),
      106,
    );

    // --- palm: curved segmented trunk, alpha frond crown --------------------
    const palmPts = [
      new Vector3(0, -0.25, 0),
      new Vector3(0.1, 0.9, 0),
      new Vector3(0.3, 2.0, 0.04),
      new Vector3(0.62, 2.95, 0.08),
      new Vector3(0.98, 3.7, 0.1),
    ];
    const palmTrunkParts: PartSpec[] = [];
    for (let i = 0; i + 1 < palmPts.length; i++) {
      const shade = 0.5 + (i % 2) * 0.09;
      palmTrunkParts.push(
        limb(
          palmPts[i] as Vector3,
          palmPts[i + 1] as Vector3,
          0.17 - i * 0.015,
          0.155 - i * 0.015,
          [shade + 0.08, shade, shade - 0.1],
        ),
      );
    }
    const palmTrunk = jitterColors(mergeParts(palmTrunkParts), 107);
    const palmTop = palmPts[palmPts.length - 1] as Vector3;
    const frondParts: PartSpec[] = [];
    for (let i = 0; i < 9; i++) {
      const yaw = (i / 9) * Math.PI * 2 + (i % 3) * 0.13;
      const roll = -0.55 - (i % 4) * 0.16;
      const s = 0.9 + (i % 3) * 0.14;
      const quat = Quaternion.RotationYawPitchRoll(yaw, ((i * 37) % 10 - 5) * 0.03, roll);
      const post = Matrix.Compose(new Vector3(s, s, s), quat, palmTop);
      const pre = Matrix.Translation(1.05, 0.12, 0);
      frondParts.push({
        data: planeData(scene, 2.3, 1.5),
        matrix: pre.multiply(post),
        color: [1, 1, 1],
      });
    }
    frondParts.push(
      { data: ballFor(0.16, 41), matrix: at(palmTop.x + 0.14, palmTop.y - 0.18, palmTop.z + 0.1), color: [0.45, 0.36, 0.24] },
      { data: ballFor(0.14, 42), matrix: at(palmTop.x - 0.12, palmTop.y - 0.2, palmTop.z - 0.06), color: [0.42, 0.33, 0.22] },
    );
    const palmCanopy = mergeParts(frondParts);

    // --- acacia: short trunk, flat umbrella crown ---------------------------
    const acaciaTrunk = jitterColors(
      mergeParts([
        limb(new Vector3(0, -0.25, 0), new Vector3(0.05, 1.3, 0), 0.22, 0.14, [0.5, 0.41, 0.32]),
        limb(new Vector3(0.05, 1.25, 0), new Vector3(1.1, 2.05, 0.3), 0.09, 0.05, [0.48, 0.39, 0.31]),
        limb(new Vector3(0.05, 1.3, 0), new Vector3(-1.0, 2.1, -0.25), 0.09, 0.05, [0.49, 0.4, 0.31]),
        limb(new Vector3(0.05, 1.35, 0), new Vector3(0.1, 2.15, -0.8), 0.08, 0.05, [0.47, 0.38, 0.3]),
      ]),
      108,
    );
    const acaciaCanopy = jitterColors(
      mergeParts([
        {
          data: ballFor(1.7, 51),
          matrix: Matrix.Compose(new Vector3(1.25, 0.42, 1.25), Quaternion.Identity(), new Vector3(0.1, 2.5, 0)),
          color: [0.52, 0.62, 0.34],
        },
        {
          data: ballFor(1.45, 52),
          matrix: Matrix.Compose(new Vector3(1.2, 0.4, 1.2), Quaternion.Identity(), new Vector3(1.15, 2.35, 0.35)),
          color: [0.55, 0.65, 0.35],
        },
        {
          data: ballFor(1.3, 53),
          matrix: Matrix.Compose(new Vector3(1.2, 0.4, 1.2), Quaternion.Identity(), new Vector3(-1.05, 2.4, -0.3)),
          color: [0.5, 0.6, 0.33],
        },
      ]),
      109,
    );

    this.species = {
      oak: { canopy: oakCanopy, trunk: oakTrunk },
      birch: { canopy: birchCanopy, trunk: birchTrunk },
      pine: { canopy: pineCanopy, trunk: pineTrunk },
      palm: { canopy: palmCanopy, trunk: palmTrunk },
      acacia: { canopy: acaciaCanopy, trunk: acaciaTrunk },
    };

    // --- rocks, bushes, logs --------------------------------------------------
    const rockFor = (seed: number): VertexData =>
      displaced(
        scene,
        () =>
          MeshBuilder.CreateIcoSphere(
            "tmp-rock",
            { radius: 0.75, subdivisions: 3 },
            scene,
          ),
        0.15,
        7,
        seed,
      );
    this.rockDataA = jitterColors(
      mergeParts([{ data: rockFor(31), matrix: at(0, 0.32, 0), color: [0.8, 0.76, 0.72] }]),
      201,
    );
    this.rockDataB = jitterColors(
      mergeParts([{ data: rockFor(32), matrix: at(0, 0.27, 0), color: [0.72, 0.68, 0.62] }]),
      202,
    );

    const bushBalls = (colors: Rgb[]): PartSpec[] => [
      {
        data: displaced(scene, () => MeshBuilder.CreateSphere("tmp-bush", { diameter: 1.05, segments: 10 }, scene), 0.12, 4, 41),
        matrix: Matrix.Compose(new Vector3(1, 0.78, 1), Quaternion.Identity(), new Vector3(0, 0.45, 0)),
        color: colors[0] as Rgb,
      },
      {
        data: displaced(scene, () => MeshBuilder.CreateSphere("tmp-bush", { diameter: 0.78, segments: 10 }, scene), 0.09, 4, 42),
        matrix: Matrix.Compose(new Vector3(1, 0.8, 1), Quaternion.Identity(), new Vector3(0.52, 0.36, 0.26)),
        color: colors[1] as Rgb,
      },
      {
        data: displaced(scene, () => MeshBuilder.CreateSphere("tmp-bush", { diameter: 0.72, segments: 10 }, scene), 0.08, 4, 43),
        matrix: Matrix.Compose(new Vector3(1, 0.8, 1), Quaternion.Identity(), new Vector3(-0.5, 0.34, -0.22)),
        color: colors[2] as Rgb,
      },
    ];
    this.bushData = jitterColors(
      mergeParts(bushBalls([
        [0.44, 0.6, 0.35],
        [0.5, 0.65, 0.38],
        [0.42, 0.58, 0.34],
      ])),
      203,
    );
    this.bushDryData = jitterColors(
      mergeParts(bushBalls([
        [1.05, 0.95, 0.72],
        [1.1, 1.0, 0.76],
        [1.0, 0.9, 0.68],
      ])),
      204,
    );

    // Fallen log: tapered trunk lying along +X with a broken stub.
    this.logData = jitterColors(
      mergeParts([
        {
          data: cylFor(0.19, 0.27, 3.4, 14),
          matrix: Matrix.Compose(
            new Vector3(1, 1, 1),
            Quaternion.RotationAxis(new Vector3(0, 0, 1), Math.PI / 2),
            new Vector3(0, 0.17, 0),
          ),
          color: [0.95, 0.82, 0.66],
        },
        limb(new Vector3(0.7, 0.28, 0.05), new Vector3(1.05, 0.62, 0.3), 0.07, 0.04, [0.9, 0.78, 0.63]),
        limb(new Vector3(-0.5, 0.3, -0.05), new Vector3(-0.75, 0.58, -0.35), 0.06, 0.035, [0.91, 0.79, 0.64]),
      ]),
      205,
    );

    // --- alpha-card geometries (near field) -----------------------------------
    const crossCards = (w: number, h: number, y: number, count: number, tint: Rgb): VertexData => {
      const parts: PartSpec[] = [];
      for (let i = 0; i < count; i++) {
        const yaw = (i / count) * Math.PI;
        const shade = 0.88 + i * 0.07;
        parts.push({
          data: planeData(scene, w, h),
          matrix: Matrix.Compose(
            new Vector3(1, 1, 1),
            Quaternion.RotationAxis(new Vector3(0, 1, 0), yaw),
            new Vector3(0, y, 0),
          ),
          color: [tint[0] * shade, tint[1] * shade, tint[2] * shade],
        });
      }
      return mergeParts(parts);
    };
    this.grassData = crossCards(0.62, 0.48, 0.24, 3, [1, 1, 1]);
    this.fernData = crossCards(1.15, 0.85, 0.42, 3, [1, 1, 1]);
    this.flowerData = crossCards(0.55, 0.85, 0.43, 2, [1, 1, 1]);
    this.reedData = crossCards(0.55, 1.35, 0.62, 3, [1, 1, 1]);
  }

  /** (Re)spawn trees/rocks/bushes/logs around a centre. */
  rebuild(
    centreLat: number,
    centreLon: number,
    frame: LocalTangentFrame,
    radiusM: number,
    caps: { trees: number; rocks: number; bushes: number },
  ): void {
    for (const m of this.spawned) {
      m.dispose();
    }
    this.spawned = [];
    this.onSpawnChanged?.();
    this.obstacles = [];

    const cosLat = Math.max(0.2, Math.cos((centreLat * Math.PI) / 180));
    const dLat = radiusM / 111320;
    const dLon = radiusM / (111320 * cosLat);

    const treeMats: Record<SpeciesId, Matrix[]> = {
      oak: [],
      birch: [],
      pine: [],
      palm: [],
      acacia: [],
    };
    const rocksA: Matrix[] = [];
    const rocksB: Matrix[] = [];
    const bushes: Matrix[] = [];
    const bushesDry: Matrix[] = [];
    const logs: Matrix[] = [];

    this.spawnTreePass(centreLat, centreLon, frame, radiusM, dLat, dLon, treeMats, caps.trees);
    this.spawnRockPass(centreLat, centreLon, frame, radiusM, dLat, dLon, rocksA, rocksB, caps.rocks);
    this.spawnBushPass(centreLat, centreLon, frame, radiusM, dLat, dLon, bushes, bushesDry, caps.bushes);
    this.spawnLogPass(centreLat, centreLon, frame, radiusM, dLat, dLon, logs);

    const spawn = (name: string, data: VertexData, mat: StandardMaterial, matrices: Matrix[], shadow: boolean): void => {
      if (matrices.length === 0) {
        return;
      }
      const mesh = meshFromData(this.scene, name, data, mat);
      mesh.thinInstanceAdd(matrices, true);
      mesh.receiveShadows = true;
      void shadow; // casters registered centrally via addShadowCaster (main)
      mesh.freezeWorldMatrix();
      this.spawned.push(mesh);
    };

    let treeCount = 0;
    (Object.keys(treeMats) as SpeciesId[]).forEach((sp) => {
      const mats = treeMats[sp];
      treeCount += mats.length;
      const geo = this.species[sp];
      spawn(`earth-${sp}-trunk`, geo.trunk, this.barkMat, mats, true);
      spawn(`earth-${sp}`, geo.canopy, sp === "palm" ? this.palmMat : this.treeMat, mats, true);
    });
    spawn("earth-rocks-a", this.rockDataA, this.rockMat, rocksA, true);
    spawn("earth-rocks-b", this.rockDataB, this.rockMat, rocksB, true);
    spawn("earth-bushes", this.bushData, this.bushMat, bushes, true);
    spawn("earth-bushes-dry", this.bushDryData, this.bushDryMat, bushesDry, true);
    spawn("earth-logs", this.logData, this.barkMat, logs, true);

    this.counts.trees = treeCount;
    this.counts.rocks = rocksA.length + rocksB.length;
    this.counts.bushes = bushes.length + bushesDry.length;
  }

  private forEachCell(
    centreLat: number,
    centreLon: number,
    cell: number,
    radiusM: number,
    dLat: number,
    dLon: number,
    visit: (clat: number, clon: number, cx: number, cy: number) => void,
  ): void {
    const cosLat = Math.max(0.2, Math.cos((centreLat * Math.PI) / 180));
    const lat0 = Math.floor((centreLat - dLat) / cell);
    const lat1 = Math.floor((centreLat + dLat) / cell);
    const lon0 = Math.floor((centreLon - dLon) / cell);
    const lon1 = Math.floor((centreLon + dLon) / cell);
    // Nearest-first: with a binding instance cap, row-major (SW->NE) order
    // starved the anchor neighbourhood and clustered spawns to one quadrant
    // (diag48 first-paint audit). Hash acceptance is per-cell, so ordering
    // only changes which cells win the cap — the ones closest to the player.
    const cells: Array<{ clat: number; clon: number; cx: number; cy: number; d2: number }> = [];
    for (let cy = lat0; cy <= lat1; cy++) {
      for (let cx = lon0; cx <= lon1; cx++) {
        const clat = (cy + 0.5) * cell;
        const clon = (cx + 0.5) * cell;
        const dxM = (clon - centreLon) * 111320 * cosLat;
        const dyM = (clat - centreLat) * 111320;
        const d2 = dxM * dxM + dyM * dyM;
        if (d2 <= radiusM * radiusM) {
          cells.push({ clat, clon, cx, cy, d2 });
        }
      }
    }
    cells.sort((a, b) => a.d2 - b.d2);
    for (const c of cells) {
      visit(c.clat, c.clon, c.cx, c.cy);
    }
  }

  /** Terrain gradient (dh/deast, dh/dnorth) at a lat/lon, ~6 m baseline. */
  private gradientAt(lat: number, lon: number): [number, number] {
    const cosLat = Math.max(0.2, Math.cos((lat * Math.PI) / 180));
    // 18 m baseline: stand-level slope, immune to micro-noise spikes that
    // wrongly rejected most trees on vegetated relief.
    const eLat = 9 / 111320;
    const eLon = 9 / (111320 * cosLat);
    const gx =
      (this.sampler.groundHeightAt(lat, lon + eLon) - this.sampler.groundHeightAt(lat, lon - eLon)) /
      (2 * eLon * 111320 * cosLat);
    const gn =
      (this.sampler.groundHeightAt(lat + eLat, lon) - this.sampler.groundHeightAt(lat - eLat, lon)) /
      (2 * eLat * 111320);
    return [gx, gn];
  }

  /** Quaternion tilting +Y onto the terrain normal (-gx, 1, gn) (Babylon z = -north). */
  private tiltQuaternion(gx: number, gn: number, yaw: number): Quaternion {
    const normal = new Vector3(-gx, 1, gn);
    normal.normalize();
    const axis = new Vector3(normal.z, 0, -normal.x);
    const sinT = axis.length();
    const tilt =
      sinT > 1e-4
        ? Quaternion.RotationAxis(axis.scale(1 / sinT), Math.asin(Math.min(1, sinT)))
        : Quaternion.Identity();
    return tilt.multiply(Quaternion.RotationYawPitchRoll(yaw, 0, 0));
  }

  private pickSpecies(weights: Partial<Record<SpeciesId, number>>, r: number): SpeciesId | null {
    let total = 0;
    for (const w of Object.values(weights)) {
      total += w ?? 0;
    }
    if (total <= 0) {
      return null;
    }
    let acc = 0;
    for (const sp of Object.keys(weights) as SpeciesId[]) {
      acc += (weights[sp] ?? 0) / total;
      if (r <= acc) {
        return sp;
      }
    }
    return "oak";
  }

  private spawnTreePass(
    centreLat: number,
    centreLon: number,
    frame: LocalTangentFrame,
    radiusM: number,
    dLat: number,
    dLon: number,
    treeMats: Record<SpeciesId, Matrix[]>,
    cap: number,
  ): void {
    const total = (): number =>
      treeMats.oak.length + treeMats.birch.length + treeMats.pine.length + treeMats.palm.length + treeMats.acacia.length;
    this.forEachCell(centreLat, centreLon, TREE_CELL, radiusM, dLat, dLon, (clat, clon, cx, cy) => {
      if (total() >= cap) return;
      // Keep the spawn viewpoint clear of trunks (first-paint framing).
      const dcM = Math.hypot((clat - centreLat) * 111320, (clon - centreLon) * 111320 * Math.cos((centreLat * Math.PI) / 180));
      if (dcM < 12) return;
      const cls = this.sampler.classAt(clat, clon);
      const hCell = this.sampler.groundHeightAt(clat, clon);
      const profile = biomeProfileAt(cls, clat, hCell, moistureAt(clat, clon));
      if (profile.treeMul <= 0) return;
      const r = hash2(cx, cy, 5001);
      const distFade = dcM <= 200 ? 1 : dcM >= 900 ? 0.22 : 1 - 0.78 * ((dcM - 200) / 700);
      const density = (TREE_DENSITY[cls] ?? 0) * profile.treeMul * (0.6 + 0.75 * moistureAt(clat, clon)) * distFade;
      if (r >= density) return;
      const jx = (hash2(cx, cy, 5011) - 0.5) * TREE_CELL;
      const jy = (hash2(cx, cy, 5012) - 0.5) * TREE_CELL;
      const lat = clat + jy;
      const lon = clon + jx;
      const h = this.sampler.groundHeightAt(lat, lon);
      if (h < 0.4 || h > 2600) return;
      const cls2 = this.sampler.classAt(lat, lon);
      if (cls2 === LandcoverClass.Ocean || cls2 === LandcoverClass.InlandWater) return;
      const moisture = moistureAt(lat, lon);
      const prof = biomeProfileAt(cls2, lat, h, moisture);
      const species = this.pickSpecies(prof.weights, hash2(cx, cy, 5005));
      if (!species) return;
      const [gx, gn] = this.gradientAt(lat, lon);
      const slope = Math.hypot(gx, gn);
      const slopeLimit =
        species === "palm" ? 0.9 : species === "pine" ? 1.8 : species === "acacia" ? 1.25 : 1.5;
      if (slope > slopeLimit) return;
      const rScale = hash2(cx, cy, 5006);
      const scale =
        species === "oak"
          ? 0.95 + rScale * 0.5
          : species === "pine"
            ? 1.0 + rScale * 0.7
            : species === "palm"
              ? 0.95 + rScale * 0.4
              : species === "acacia"
                ? 0.9 + rScale * 0.45
                : 0.9 + rScale * 0.5;
      const enu = frame.geodeticToLocal(lat, lon, h);
      const pos = new Vector3(enu.x, enu.z - 0.15 * scale, -enu.y);
      const yaw = hash2(cx, cy, 5002) * Math.PI * 2;
      const lean = (hash2(cx, cy, 5003) - 0.5) * 0.06;
      const mat = Matrix.Compose(
        new Vector3(scale, scale * (0.9 + r * 0.25), scale),
        Quaternion.RotationYawPitchRoll(yaw, lean, 0),
        pos,
      );
      treeMats[species].push(mat);
      this.obstacles.push({ x: pos.x, z: pos.z, r: (species === "oak" ? 0.5 : 0.4) * scale });
    });
  }

  private spawnRockPass(
    centreLat: number,
    centreLon: number,
    frame: LocalTangentFrame,
    radiusM: number,
    dLat: number,
    dLon: number,
    rocksA: Matrix[],
    rocksB: Matrix[],
    cap: number,
  ): void {
    this.forEachCell(centreLat, centreLon, ROCK_CELL, radiusM, dLat, dLon, (clat, clon, cx, cy) => {
      if (rocksA.length + rocksB.length >= cap) return;
      const r = hash2(cx, cy, 6001);
      const cls = this.sampler.classAt(clat, clon);
      if (r >= (ROCK_DENSITY[cls] ?? 0)) return;
      const jx = (hash2(cx, cy, 6011) - 0.5) * ROCK_CELL;
      const jy = (hash2(cx, cy, 6012) - 0.5) * ROCK_CELL;
      const lat = clat + jy;
      const lon = clon + jx;
      const h = this.sampler.groundHeightAt(lat, lon);
      // Shore boulders may sit partly submerged at the waterline.
      if (h < -1.6) return;
      const enu = frame.geodeticToLocal(lat, lon, h);
      const pos = new Vector3(enu.x, enu.z - 0.12, -enu.y);
      let scale = 0.45 + hash2(cx, cy, 6002) * 1.15;
      if (h < 0) scale *= 1.55;
      const yaw = hash2(cx, cy, 6003) * Math.PI * 2;
      const pitch = (hash2(cx, cy, 6004) - 0.5) * 0.5;
      const mat = Matrix.Compose(
        new Vector3(scale, scale * (0.65 + hash2(cx, cy, 6005) * 0.5), scale),
        Quaternion.RotationYawPitchRoll(yaw, pitch, 0),
        pos,
      );
      if (hash2(cx, cy, 6006) < 0.5) {
        rocksA.push(mat);
      } else {
        rocksB.push(mat);
      }
      if (scale > 0.9) {
        this.obstacles.push({ x: pos.x, z: pos.z, r: 0.55 * scale });
      }
    });
  }

  private spawnBushPass(
    centreLat: number,
    centreLon: number,
    frame: LocalTangentFrame,
    radiusM: number,
    dLat: number,
    dLon: number,
    bushes: Matrix[],
    bushesDry: Matrix[],
    cap: number,
  ): void {
    const cell = 0.00016;
    this.forEachCell(centreLat, centreLon, cell, radiusM, dLat, dLon, (clat, clon, cx, cy) => {
      if (bushes.length + bushesDry.length >= cap) return;
      const cls = this.sampler.classAt(clat, clon);
      const base = BUSH_DENSITY[cls] ?? 0;
      if (base <= 0) return;
      const moisture = moistureAt(clat, clon);
      const density = base * (cls === LandcoverClass.Desert ? 1 : 0.45 + 0.9 * moisture);
      const r = hash2(cx, cy, 7001);
      if (r >= density) return;
      const jx = (hash2(cx, cy, 7011) - 0.5) * cell;
      const jy = (hash2(cx, cy, 7012) - 0.5) * cell;
      const lat = clat + jy;
      const lon = clon + jx;
      const h = this.sampler.groundHeightAt(lat, lon);
      if (h < 0.3 || h > 2800) return;
      const [bgx, bgn] = this.gradientAt(lat, lon);
      if (Math.hypot(bgx, bgn) > 1.3) return;
      const enu = frame.geodeticToLocal(lat, lon, h);
      const pos = new Vector3(enu.x, enu.z - 0.05, -enu.y);
      const scale = 0.7 + hash2(cx, cy, 7002) * 1.1;
      const yaw = hash2(cx, cy, 7003) * Math.PI * 2;
      const mat = Matrix.Compose(
        new Vector3(scale, scale, scale),
        Quaternion.RotationYawPitchRoll(yaw, 0, 0),
        pos,
      );
      const profile = biomeProfileAt(cls, lat, h, moisture);
      const dryChance =
        cls === LandcoverClass.Desert || moisture < 0.42
          ? Math.max(profile.dryBush, 0.9)
          : profile.dryBush;
      if (hash2(cx, cy, 7004) < dryChance) {
        bushesDry.push(mat);
      } else {
        bushes.push(mat);
      }
    });
  }

  private spawnLogPass(
    centreLat: number,
    centreLon: number,
    frame: LocalTangentFrame,
    radiusM: number,
    dLat: number,
    dLon: number,
    logs: Matrix[],
  ): void {
    this.forEachCell(centreLat, centreLon, LOG_CELL, radiusM, dLat, dLon, (clat, clon, cx, cy) => {
      if (logs.length >= LOG_CAP) return;
      const cls = this.sampler.classAt(clat, clon);
      const hCell = this.sampler.groundHeightAt(clat, clon);
      const profile = biomeProfileAt(cls, clat, hCell, moistureAt(clat, clon));
      if (profile.log <= 0) return;
      if (hash2(cx, cy, 9001) >= profile.log * (0.4 + moistureAt(clat, clon))) return;
      const lat = clat + (hash2(cx, cy, 9011) - 0.5) * LOG_CELL;
      const lon = clon + (hash2(cx, cy, 9012) - 0.5) * LOG_CELL;
      const h = this.sampler.groundHeightAt(lat, lon);
      if (h < 0.35 || h > 2200) return;
      const [gx, gn] = this.gradientAt(lat, lon);
      if (Math.hypot(gx, gn) > 0.6) return;
      const dcM = Math.hypot(
        (lat - centreLat) * 111320,
        (lon - centreLon) * 111320 * Math.cos((centreLat * Math.PI) / 180),
      );
      if (dcM < 8) return; // keep the spawn pad clear of fallen trunks
      const enu = frame.geodeticToLocal(lat, lon, h);
      const pos = new Vector3(enu.x, enu.z - 0.1, -enu.y);
      const scale = 0.8 + hash2(cx, cy, 9002) * 0.7;
      const yaw = hash2(cx, cy, 9003) * Math.PI * 2;
      logs.push(
        Matrix.Compose(
          new Vector3(scale, scale, scale),
          Quaternion.RotationYawPitchRoll(yaw, 0, 0),
          pos,
        ),
      );
      this.obstacles.push({ x: pos.x, z: pos.z, r: 1.1 * scale });
    });
  }

  /**
   * Refresh the near-field understory (grass, ferns, flowers, reeds) around
   * the player. Called whenever the player strayed ~25 m from the centre.
   */
  refreshNearField(
    playerLat: number,
    playerLon: number,
    frame: LocalTangentFrame,
    radiusM: number,
    caps: { grass: number; ferns: number; flowers: number; reeds: number },
  ): void {
    for (const m of this.nearMeshes) {
      m.dispose();
    }
    this.nearMeshes = [];
    this.windEntries = [];
    this.onSpawnChanged?.();

    const dLat = radiusM / 111320;
    const dLon = radiusM / (111320 * Math.max(0.2, Math.cos((playerLat * Math.PI) / 180)));

    interface Rec {
      pos: Vector3;
      quat: Quaternion;
      scale: Vector3;
      phase: number;
    }
    const grass: Rec[] = [];
    const ferns: Rec[] = [];
    const flowers: Rec[] = [];
    const reeds: Rec[] = [];

    const weed = (
      out: Rec[],
      cap: number,
      cell: number,
      seed: number,
      accept: (lat: number, lon: number, cls: number, h: number, moisture: number) => boolean,
      scaleFn: (cx: number, cy: number) => number,
      tiltToNormal: boolean,
    ): void => {
      this.forEachCell(playerLat, playerLon, cell, radiusM, dLat, dLon, (clat, clon, cx, cy) => {
        if (out.length >= cap) return;
        const cls = this.sampler.classAt(clat, clon);
        if (hash2(cx, cy, seed) >= (GRASS_DENSITY[cls] ?? 0) && out !== grass) {
          // Non-grass layers gate on their own probability inside accept().
        }
        const lat = clat + (hash2(cx, cy, seed + 10) - 0.5) * cell;
        const lon = clon + (hash2(cx, cy, seed + 11) - 0.5) * cell;
        const h = this.sampler.groundHeightAt(lat, lon);
        const moisture = moistureAt(lat, lon);
        if (!accept(lat, lon, this.sampler.classAt(lat, lon), h, moisture)) return;
        const [gx, gn] = this.gradientAt(lat, lon);
        if (Math.hypot(gx, gn) > 1.4) return;
        const enu = frame.geodeticToLocal(lat, lon, h);
        const yaw = hash2(cx, cy, seed + 1) * Math.PI;
        const s = scaleFn(cx, cy);
        const yawQuat = Quaternion.RotationYawPitchRoll(yaw, 0, 0);
        const quat = tiltToNormal
          ? Quaternion.Slerp(yawQuat, this.tiltQuaternion(gx, gn, yaw), 0.45)
          : yawQuat;
        out.push({
          pos: new Vector3(enu.x, enu.z - 0.04, -enu.y),
          quat,
          scale: new Vector3(s, s, s),
          phase: hash2(cx, cy, seed + 2) * Math.PI * 2,
        });
      });
    };

    // Grass carpet (density by class, moisture-modulated; desert stays sparse).
    weed(
      grass,
      caps.grass,
      GRASS_CELL,
      8001,
      (lat, lon, cls, h, moisture) => {
        if ((GRASS_DENSITY[cls] ?? 0) <= 0) return false;
        if (hash2(Math.round(lat / GRASS_CELL), Math.round(lon / GRASS_CELL), 8001) >= (GRASS_DENSITY[cls] ?? 0) * (cls === LandcoverClass.Desert ? 1 : 0.45 + 0.9 * moisture)) {
          return false;
        }
        return h > 0.25 && h <= 2700;
      },
      (cx, cy) => 0.62 + hash2(cx, cy, 8003) * 0.5,
      true,
    );
    // Ferns: shaded moist understory under temperate/wet forest.
    weed(
      ferns,
      caps.ferns,
      FERN_CELL,
      8101,
      (lat, lon, cls, h, moisture) => {
        if (cls === LandcoverClass.Ocean || cls === LandcoverClass.Ice || cls === LandcoverClass.InlandWater) {
          return false;
        }
        const profile = biomeProfileAt(cls, lat, h, moisture);
        if (profile.fern <= 0) return false;
        return (
          h > 0.25 &&
          h <= 2400 &&
          hash2(Math.round(lat / FERN_CELL), Math.round(lon / FERN_CELL), 8101) <
            profile.fern * (0.35 + 1.2 * moisture)
        );
      },
      (cx, cy) => 0.55 + hash2(cx, cy, 8103) * 0.5,
      true,
    );
    // Flowers: meadow/forest-edge colour pops.
    weed(
      flowers,
      caps.flowers,
      FLOWER_CELL,
      8201,
      (lat, lon, cls, h, moisture) => {
        if (cls === LandcoverClass.Ocean || cls === LandcoverClass.Ice || cls === LandcoverClass.InlandWater) {
          return false;
        }
        const profile = biomeProfileAt(cls, lat, h, moisture);
        if (profile.flower <= 0) return false;
        return (
          h > 0.25 &&
          h <= 2100 &&
          hash2(Math.round(lat / FLOWER_CELL), Math.round(lon / FLOWER_CELL), 8201) <
            profile.flower * (0.4 + moisture)
        );
      },
      (cx, cy) => 0.55 + hash2(cx, cy, 8203) * 0.35,
      true,
    );
    // Reeds: shoreline fringe wherever dry land meets shallow water.
    weed(
      reeds,
      caps.reeds,
      REED_CELL,
      8301,
      (lat, lon, cls, h, moisture) => {
        if (cls === LandcoverClass.Ice) return false;
        if (h < -0.55 || h > 0.8) return false;
        return moisture > 0.18 || cls === LandcoverClass.Wetland;
      },
      (cx, cy) => 0.85 + hash2(cx, cy, 8303) * 0.5,
      true,
    );

    this.nearCentre = { lat: playerLat, lon: playerLon };
    this.counts.grassBlades = grass.length;
    this.counts.ferns = ferns.length;
    this.counts.flowers = flowers.length;
    this.counts.reeds = reeds.length;

    // Biome grass tint at the player (dry straw vs lush green).
    const pCls = this.sampler.classAt(playerLat, playerLon);
    const pMoisture = moistureAt(playerLat, playerLon);
    if (
      pCls === LandcoverClass.Desert ||
      (pCls === LandcoverClass.Plain && pMoisture < 0.42) ||
      (pCls === LandcoverClass.Plateau && pMoisture < 0.5)
    ) {
      this.grassMat.diffuseColor = new Color3(0.98, 0.9, 0.64);
    } else if (pCls === LandcoverClass.Mountain || pCls === LandcoverClass.Tundra) {
      this.grassMat.diffuseColor = new Color3(0.85, 0.88, 0.72);
    } else {
      this.grassMat.diffuseColor = new Color3(0.75, 0.82, 0.6);
    }

    const spawnNear = (
      name: string,
      data: VertexData,
      mat: StandardMaterial,
      recs: Rec[],
      windAmp: number,
    ): void => {
      if (recs.length === 0) {
        return;
      }
      const mesh = meshFromData(this.scene, name, data, mat);
      const mats = recs.map((r) => Matrix.Compose(r.scale, r.quat, r.pos));
      mesh.thinInstanceAdd(mats, true);
      mesh.receiveShadows = true;
      mesh.freezeWorldMatrix();
      this.nearMeshes.push(mesh);
      this.windEntries.push({
        mesh,
        base: recs.map((r) => ({ pos: r.pos, quat: r.quat, scale: r.scale })),
        phase: Float32Array.from(recs.map((r) => r.phase)),
        amp: windAmp,
      });
    };
    spawnNear("earth-grass", this.grassData, this.grassMat, grass, 0.055);
    spawnNear("earth-ferns", this.fernData, this.fernMat, ferns, 0.04);
    spawnNear("earth-flowers", this.flowerData, this.flowerMat, flowers, 0.05);
    spawnNear("earth-reeds", this.reedData, this.reedMat, reeds, 0.06);
  }

  /**
   * Gentle wind sway for near-field cards (throttled to ~12 Hz internally;
   * amplitudes are radians of lean about the tuft base).
   */
  animateWind(tSeconds: number): void {
    if (tSeconds - this.lastWindT < 0.08) {
      return;
    }
    this.lastWindT = tSeconds;
    for (const entry of this.windEntries) {
      const { mesh, base, phase, amp } = entry;
      for (let i = 0; i < base.length; i++) {
        const b = base[i] as { pos: Vector3; quat: Quaternion; scale: Vector3 };
        const ph = phase[i] as number;
        const sway =
          Math.sin(tSeconds * 1.9 + ph) * amp +
          Math.sin(tSeconds * 3.7 + ph * 1.7) * amp * 0.35;
        const gust = 0.75 + 0.25 * Math.sin(tSeconds * 0.6 + ph * 0.3);
        const q = b.quat
          .multiply(Quaternion.RotationAxis(new Vector3(1, 0, 0), sway * gust))
          .multiply(Quaternion.RotationAxis(new Vector3(0, 0, 1), sway * 0.6 * gust));
        mesh.thinInstanceSetMatrixAt(i, Matrix.Compose(b.scale, q, b.pos), false);
      }
      mesh.thinInstanceBufferUpdated("matrix");
    }
  }

  /** True when the near field should be refreshed for a new player lat/lon. */
  grassStale(lat: number, lon: number): boolean {
    if (Number.isNaN(this.nearCentre.lat)) {
      return true;
    }
    const dLat = (lat - this.nearCentre.lat) * 111320;
    const dLon = (lon - this.nearCentre.lon) * 111320 * Math.cos((lat * Math.PI) / 180);
    return Math.hypot(dLat, dLon) > 25;
  }

  /**
   * Subscribe to spawn changes: invoked after every respawn so the shadow
   * generator can register the fresh meshes (the old meshes are disposed,
   * and a stale renderList silently killed all shadows — QA round m2d).
   */
  onSpawnChanged: (() => void) | null = null;

  /**
   * Solid spawned meshes registered as shadow casters by the caller.
   * Near-field alpha cards are deliberately excluded (cost + artefacts).
   */
  getSpawnedMeshes(): Mesh[] {
    return [...this.spawned];
  }

  dispose(): void {
    for (const m of this.spawned) {
      m.dispose();
    }
    this.spawned = [];
    for (const m of this.nearMeshes) {
      m.dispose();
    }
    this.nearMeshes = [];
    this.windEntries = [];
  }
}
