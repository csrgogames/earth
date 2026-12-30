// EARTH (web) - procedural vegetation & rocks (thin-instanced).
//
// Placement is a pure function of absolute lat/lon grid cells (hash of the
// cell indices), so trees stay planted in the same world spot no matter how
// often the ground patch recentres. Density follows the coarse land-cover
// class: forests get canopy, deserts get shrubs and rocks, ice gets rocks
// only. Geometry is smooth-shaded and fbm-displaced along vertex normals
// (lumpy canopies, no faceted low-poly look); trunks use the bark detail
// material, canopies the leaf detail material. Placement respects terrain
// slope: nothing grows on cliff faces, and grass tufts tilt to the local
// terrain normal so they sit into the ground on hillsides.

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
}

const TREE_CELL = 0.00024; // ~27 m
const ROCK_CELL = 0.0002; // ~22 m
const GRASS_CELL = 0.000032; // ~3.6 m

const TREE_DENSITY: Record<number, number> = {
  [LandcoverClass.Vegetated]: 0.62,
  [LandcoverClass.Lowland]: 0.34,
  [LandcoverClass.Valley]: 0.3,
  [LandcoverClass.Plain]: 0.09,
  [LandcoverClass.Plateau]: 0.13,
  [LandcoverClass.Foothills]: 0.22,
  [LandcoverClass.Mountain]: 0.12,
  [LandcoverClass.Tundra]: 0.05,
  [LandcoverClass.Wetland]: 0.18,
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
  [LandcoverClass.Mountain]: 0.22,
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

export class VegetationField {
  obstacles: Obstacle[] = [];
  counts: VegetationCounts = { trees: 0, rocks: 0, bushes: 0, grassBlades: 0 };

  private readonly scene: Scene;
  private readonly sampler: TerrainSampler;
  private readonly broadleafData: VertexData;
  private readonly broadleafTrunkData: VertexData;
  private readonly pineData: VertexData;
  private readonly pineTrunkData: VertexData;
  private readonly rockDataA: VertexData;
  private readonly rockDataB: VertexData;
  private readonly bushData: VertexData;
  private readonly grassData: VertexData;
  private readonly treeMat: StandardMaterial;
  private readonly barkMat: StandardMaterial;
  private readonly rockMat: StandardMaterial;
  private readonly bushMat: StandardMaterial;
  private readonly grassMat: StandardMaterial;
  private spawned: Mesh[] = [];
  private grassMesh: Mesh | null = null;
  private grassCentre = { lat: Number.NaN, lon: Number.NaN };

  constructor(scene: Scene, textures: ProceduralTextures, sampler: TerrainSampler) {
    this.scene = scene;
    this.sampler = sampler;

    // Materials (vertex colours multiply the detail texture).
    this.treeMat = new StandardMaterial("earth-tree-mat", scene);
    this.treeMat.diffuseTexture = textures.leafDetail;
    this.treeMat.bumpTexture = textures.leafDetail;
    this.treeMat.diffuseColor = new Color3(1, 1, 1);
    this.treeMat.specularColor = new Color3(0.04, 0.04, 0.04);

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
    this.bushMat.diffuseColor = new Color3(1, 1, 1);
    this.bushMat.specularColor = new Color3(0.03, 0.03, 0.03);

    this.grassMat = new StandardMaterial("earth-grass-mat", scene);
    this.grassMat.diffuseTexture = textures.grassBlades;
    this.grassMat.diffuseColor = new Color3(0.72, 0.8, 0.66);
    this.grassMat.specularColor = Color3.Black();
    this.grassMat.alphaCutOff = 0.45;
    this.grassMat.sideOrientation = VertexData.DOUBLESIDE;

    // --- source geometries --------------------------------------------------
    const trunkFor = (hgt: number): VertexData => {
      const m = MeshBuilder.CreateCylinder(
        "tmp-trunk",
        { diameterTop: 0.15, diameterBottom: 0.3, height: hgt, tessellation: 10 },
        scene,
      );
      const d = VertexData.ExtractFromMesh(m, true);
      m.dispose();
      return d;
    };
    const ballFor = (r: number, seed: number): VertexData =>
      displaced(
        scene,
        () =>
          MeshBuilder.CreateSphere(
            "tmp-ball",
            { diameter: r * 2, segments: 15 },
            scene,
          ),
        r * 0.21,
        3,
        seed,
      );
    const coneFor = (r: number, hgt: number, seed: number): VertexData =>
      displaced(
        scene,
        () =>
          MeshBuilder.CreateCylinder(
            "tmp-cone",
            { diameterTop: 0.02, diameterBottom: r * 2, height: hgt, tessellation: 12 },
            scene,
          ),
        r * 0.1,
        4,
        seed,
      );

    const at = (x: number, y: number, z: number, s = 1): Matrix =>
      Matrix.Compose(
        new Vector3(s, s, s),
        Quaternion.Identity(),
        new Vector3(x, y, z),
      );

    this.broadleafTrunkData = mergeParts([
      { data: trunkFor(2.3), matrix: at(0, 1.15, 0), color: [0.72, 0.62, 0.52] },
    ]);
    this.broadleafData = mergeParts([
      { data: ballFor(1.55, 11), matrix: at(0, 2.95, 0), color: [0.44, 0.69, 0.37] },
      { data: ballFor(1.15, 12), matrix: at(0.95, 2.5, 0.3), color: [0.5, 0.74, 0.4] },
      { data: ballFor(1.05, 13), matrix: at(-0.9, 2.6, -0.35), color: [0.4, 0.65, 0.35] },
      { data: ballFor(0.85, 14), matrix: at(0.15, 3.7, -0.2), color: [0.54, 0.76, 0.43] },
    ]);

    this.pineTrunkData = mergeParts([
      { data: trunkFor(1.6), matrix: at(0, 0.8, 0), color: [0.66, 0.54, 0.44] },
    ]);
    this.pineData = mergeParts([
      { data: coneFor(1.5, 2.2, 21), matrix: at(0, 2.3, 0), color: [0.4, 0.62, 0.38] },
      { data: coneFor(1.18, 1.9, 22), matrix: at(0, 3.3, 0), color: [0.43, 0.66, 0.4] },
      { data: coneFor(0.85, 1.7, 23), matrix: at(0, 4.25, 0), color: [0.46, 0.7, 0.42] },
      { data: coneFor(0.5, 1.4, 24), matrix: at(0, 5.1, 0), color: [0.5, 0.74, 0.44] },
    ]);

    const rockFor = (seed: number): VertexData =>
      displaced(
        scene,
        () =>
          MeshBuilder.CreateIcoSphere(
            "tmp-rock",
            { radius: 0.75, subdivisions: 3 },
            scene,
          ),
        0.13,
        7,
        seed,
      );
    this.rockDataA = mergeParts([{ data: rockFor(31), matrix: at(0, 0.35, 0, 1), color: [0.78, 0.74, 0.7] }]);
    this.rockDataB = mergeParts([{ data: rockFor(32), matrix: at(0, 0.3, 0, 1), color: [0.7, 0.66, 0.6] }]);

    const bushBall = (d: number, seed: number): VertexData =>
      displaced(
        scene,
        () => MeshBuilder.CreateSphere("tmp-bush", { diameter: d, segments: 10 }, scene),
        d * 0.11,
        4,
        seed,
      );
    this.bushData = mergeParts([
      {
        data: bushBall(1.05, 41),
        matrix: Matrix.Compose(new Vector3(1, 0.78, 1), Quaternion.Identity(), new Vector3(0, 0.45, 0)),
        color: [0.4, 0.56, 0.33],
      },
      {
        data: bushBall(0.78, 42),
        matrix: Matrix.Compose(new Vector3(1, 0.8, 1), Quaternion.Identity(), new Vector3(0.52, 0.36, 0.26)),
        color: [0.46, 0.61, 0.36],
      },
      {
        data: bushBall(0.72, 43),
        matrix: Matrix.Compose(new Vector3(1, 0.8, 1), Quaternion.Identity(), new Vector3(-0.5, 0.34, -0.22)),
        color: [0.38, 0.54, 0.32],
      },
    ]);

    // Grass: two crossed alpha quads.
    this.grassData = mergeParts([
      {
        data: planeData(scene, 0.55, 0.5),
        matrix: at(0, 0.25, 0),
        color: [1, 1, 1],
      },
      {
        data: planeData(scene, 0.55, 0.5),
        matrix: Matrix.Compose(
          new Vector3(1, 1, 1),
          Quaternion.RotationAxis(new Vector3(0, 1, 0), Math.PI / 2),
          new Vector3(0, 0.25, 0),
        ),
        color: [0.82, 0.88, 0.76],
      },
    ]);
  }

  /** (Re)spawn trees/rocks/bushes around a centre. Returns after disposal of the old set. */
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
    this.grassCentre = { lat: Number.NaN, lon: Number.NaN };
    if (this.grassMesh) {
      this.grassMesh.dispose();
      this.grassMesh = null;
    }

    const cosLat = Math.max(0.2, Math.cos((centreLat * Math.PI) / 180));
    const dLat = radiusM / 111320;
    const dLon = radiusM / (111320 * cosLat);

    const broadleaf: Matrix[] = [];
    const pine: Matrix[] = [];
    const rocksA: Matrix[] = [];
    const rocksB: Matrix[] = [];
    const bushes: Matrix[] = [];

    this.spawnTreePass(centreLat, centreLon, frame, radiusM, dLat, dLon, broadleaf, pine, caps.trees);
    this.spawnRockPass(centreLat, centreLon, frame, radiusM, dLat, dLon, rocksA, rocksB, caps.rocks);
    this.spawnBushPass(centreLat, centreLon, frame, radiusM, dLat, dLon, bushes, caps.bushes);

    const spawn = (name: string, data: VertexData, mat: StandardMaterial, matrices: Matrix[], shadow: boolean): void => {
      if (matrices.length === 0) {
        return;
      }
      const mesh = meshFromData(this.scene, name, data, mat);
      mesh.thinInstanceAdd(matrices, true);
      mesh.receiveShadows = true;
      mesh.freezeWorldMatrix();
      this.spawned.push(mesh);
    };

    spawn("earth-broadleaf-trunk", this.broadleafTrunkData, this.barkMat, broadleaf, true);
    spawn("earth-pine-trunk", this.pineTrunkData, this.barkMat, pine, true);
    spawn("earth-broadleaf", this.broadleafData, this.treeMat, broadleaf, true);
    spawn("earth-pines", this.pineData, this.treeMat, pine, true);
    spawn("earth-rocks-a", this.rockDataA, this.rockMat, rocksA, true);
    spawn("earth-rocks-b", this.rockDataB, this.rockMat, rocksB, true);
    spawn("earth-bushes", this.bushData, this.bushMat, bushes, true);

    this.counts.trees = broadleaf.length + pine.length;
    this.counts.rocks = rocksA.length + rocksB.length;
    this.counts.bushes = bushes.length;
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
    for (let cy = lat0; cy <= lat1; cy++) {
      for (let cx = lon0; cx <= lon1; cx++) {
        const clat = (cy + 0.5) * cell;
        const clon = (cx + 0.5) * cell;
        const distM = Math.hypot(
          (clat - centreLat) * 111320,
          (clon - centreLon) * 111320 * cosLat,
        );
        if (distM <= radiusM) {
          visit(clat, clon, cx, cy);
        }
      }
    }
  }

  /** Terrain gradient (dh/deast, dh/dnorth) at a lat/lon, ~6 m baseline. */
  private gradientAt(lat: number, lon: number): [number, number] {
    const cosLat = Math.max(0.2, Math.cos((lat * Math.PI) / 180));
    const eLat = 3 / 111320;
    const eLon = 3 / (111320 * cosLat);
    const gx =
      (this.sampler.groundHeightAt(lat, lon + eLon) - this.sampler.groundHeightAt(lat, lon - eLon)) /
      (2 * eLon * 111320 * cosLat);
    const gn =
      (this.sampler.groundHeightAt(lat + eLat, lon) - this.sampler.groundHeightAt(lat - eLat, lon)) /
      (2 * eLat * 111320);
    return [gx, gn];
  }

  private spawnTreePass(
    centreLat: number,
    centreLon: number,
    frame: LocalTangentFrame,
    radiusM: number,
    dLat: number,
    dLon: number,
    broadleaf: Matrix[],
    pine: Matrix[],
    cap: number,
  ): void {
    this.forEachCell(centreLat, centreLon, TREE_CELL, radiusM, dLat, dLon, (clat, clon, cx, cy) => {
      if (broadleaf.length + pine.length >= cap) return;
      const r = hash2(cx, cy, 5001);
      const cls = this.sampler.classAt(clat, clon);
      const density = TREE_DENSITY[cls] ?? 0;
      if (r >= density) return;
      const jx = (hash2(cx, cy, 5011) - 0.5) * TREE_CELL;
      const jy = (hash2(cx, cy, 5012) - 0.5) * TREE_CELL;
      const lat = clat + jy;
      const lon = clon + jx;
      const h = this.sampler.groundHeightAt(lat, lon);
      if (h < 0.4 || h > 2600) return;
      const cls2 = this.sampler.classAt(lat, lon);
      if (cls2 === LandcoverClass.Ocean || cls2 === LandcoverClass.InlandWater) return;
      const [gx, gn] = this.gradientAt(lat, lon);
      if (Math.hypot(gx, gn) > 1.0) return;
      const scale = 0.8 + r * 0.9;
      const enu = frame.geodeticToLocal(lat, lon, h);
      const pos = new Vector3(enu.x, enu.z - 0.12 * scale, -enu.y);
      const pineChance =
        h > 1800 ? 1 : Math.abs(lat) > 48 || cls === LandcoverClass.Tundra || h > 1200 ? 0.55 : 0.18;
      const yaw = hash2(cx, cy, 5002) * Math.PI * 2;
      const lean = (hash2(cx, cy, 5003) - 0.5) * 0.06;
      const mat = Matrix.Compose(
        new Vector3(scale, scale * (0.9 + r * 0.25), scale),
        Quaternion.RotationYawPitchRoll(yaw, lean, 0),
        pos,
      );
      if (hash2(cx, cy, 5004) < pineChance) {
        pine.push(mat);
      } else {
        broadleaf.push(mat);
      }
      this.obstacles.push({ x: pos.x, z: pos.z, r: 0.42 * scale });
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
      if (h < -0.5) return;
      const enu = frame.geodeticToLocal(lat, lon, h);
      const pos = new Vector3(enu.x, enu.z - 0.12, -enu.y);
      const scale = 0.45 + hash2(cx, cy, 6002) * 1.15;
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
      this.obstacles.push({ x: pos.x, z: pos.z, r: 0.55 * scale });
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
    cap: number,
  ): void {
    const cell = 0.00016;
    this.forEachCell(centreLat, centreLon, cell, radiusM, dLat, dLon, (clat, clon, cx, cy) => {
      if (bushes.length >= cap) return;
      const r = hash2(cx, cy, 7001);
      const cls = this.sampler.classAt(clat, clon);
      if (r >= (BUSH_DENSITY[cls] ?? 0)) return;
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
      bushes.push(
        Matrix.Compose(
          new Vector3(scale, scale, scale),
          Quaternion.RotationYawPitchRoll(yaw, 0, 0),
          pos,
        ),
      );
    });
  }

  /**
   * Refresh the near-field grass carpet around the player. Cheap enough to
   * call whenever the player has moved ~25 m from the last grass centre.
   */
  refreshGrass(
    playerLat: number,
    playerLon: number,
    frame: LocalTangentFrame,
    radiusM: number,
    cap: number,
  ): void {
    if (this.grassMesh) {
      this.grassMesh.dispose();
      this.grassMesh = null;
    }
    const dLat = radiusM / 111320;
    const dLon = radiusM / (111320 * Math.max(0.2, Math.cos((playerLat * Math.PI) / 180)));
    const matrices: Matrix[] = [];
    this.forEachCell(playerLat, playerLon, GRASS_CELL, radiusM, dLat, dLon, (clat, clon, cx, cy) => {
      if (matrices.length >= cap) return;
      const r = hash2(cx, cy, 8001);
      const cls = this.sampler.classAt(clat, clon);
      if (r >= (GRASS_DENSITY[cls] ?? 0)) return;
      const lat = clat + (hash2(cx, cy, 8011) - 0.5) * GRASS_CELL;
      const lon = clon + (hash2(cx, cy, 8012) - 0.5) * GRASS_CELL;
      const h = this.sampler.groundHeightAt(lat, lon);
      if (h < 0.25 || h > 2700) return;
      const [gx, gn] = this.gradientAt(lat, lon);
      if (Math.hypot(gx, gn) > 1.4) return;
      const enu = frame.geodeticToLocal(lat, lon, h);
      const yaw = hash2(cx, cy, 8002) * Math.PI;
      const scale = 0.75 + hash2(cx, cy, 8003) * 0.7;
      // Tilt the tuft to the terrain normal (Babylon z = -north, so the
      // normal is (-gx, 1, gn)) and sink it slightly into the slope.
      const normal = new Vector3(-gx, 1, gn);
      normal.normalize();
      const axis = new Vector3(normal.z, 0, -normal.x);
      const sinT = axis.length();
      const tilt =
        sinT > 1e-4
          ? Quaternion.RotationAxis(axis.scale(1 / sinT), Math.asin(Math.min(1, sinT)))
          : Quaternion.Identity();
      const q = tilt.multiply(Quaternion.RotationYawPitchRoll(yaw, 0, 0));
      matrices.push(
        Matrix.Compose(
          new Vector3(scale, scale, scale),
          q,
          new Vector3(enu.x, enu.z - 0.04, -enu.y),
        ),
      );
    });
    this.grassCentre = { lat: playerLat, lon: playerLon };
    this.counts.grassBlades = matrices.length;
    if (matrices.length === 0) {
      return;
    }
    const mesh = meshFromData(this.scene, "earth-grass", this.grassData, this.grassMat);
    mesh.thinInstanceAdd(matrices, true);
    mesh.receiveShadows = true;
    mesh.freezeWorldMatrix();
    this.grassMesh = mesh;
  }

  /** True when grass should be refreshed for a new player lat/lon. */
  grassStale(lat: number, lon: number): boolean {
    if (Number.isNaN(this.grassCentre.lat)) {
      return true;
    }
    const dLat = (lat - this.grassCentre.lat) * 111320;
    const dLon = (lon - this.grassCentre.lon) * 111320 * Math.cos((lat * Math.PI) / 180);
    return Math.hypot(dLat, dLon) > 25;
  }

  /**
   * Subscribe to spawn changes: invoked after every respawn so the shadow
   * generator can register the fresh meshes (the old meshes are disposed,
   * and a stale renderList silently killed all shadows — QA round m2d).
   */
  onSpawnChanged: (() => void) | null = null;

  /** Currently spawned thin-instanced meshes (for shadow registration). */
  getSpawnedMeshes(): Mesh[] {
    return [...this.spawned];
  }

  dispose(): void {
    for (const m of this.spawned) {
      m.dispose();
    }
    this.spawned = [];
    this.grassMesh?.dispose();
    this.grassMesh = null;
  }
}

function planeData(scene: Scene, w: number, h: number): VertexData {
  const m = MeshBuilder.CreatePlane("tmp-plane", { width: w, height: h }, scene);
  const d = VertexData.ExtractFromMesh(m, true);
  m.dispose();
  return d;
}
