// EARTH - the space-view globe: ellipsoid mesh + stitched imagery texture.
//
// Geometry is built from real WGS84 ECEF points (geodeticToEcef at h=0)
// scaled to a scene radius of 100 units, so the oblate shape is honest.
// ECEF -> Babylon mapping is (x, z, y): north pole on +Y, lon 0 on +X and
// lon +90E toward +Z. Babylon is left-handed: with the camera at +X looking
// at the origin, screen-right is +Z, so east appears on the right and the
// globe is NOT mirrored. (The earlier (x, z, -y) proper-rotation guess
// mirrored geometry longitude against the texture: captures showed the
// Americas centred while the readout said +134E instead of -134W. With
// (x, z, y) the geometry, the texture and every lat/lon readout agree.)
//
// The texture is stitched in-browser from the committed imagery tile pack
// (Natural Earth shaded relief, appearance only — never used as heights).

import {
  Color3,
  DynamicTexture,
  Engine,
  Mesh,
  Scene,
  StandardMaterial,
  Texture,
  Vector3,
  VertexData,
} from "@babylonjs/core";
import { TileClient } from "../data/tileClient";
import {
  ecefToGeodetic,
  geodeticToEcef,
  SEMI_MAJOR_AXIS,
  type GeodeticPosition,
} from "../geo/geodesy";
import { numberOfXTilesAtLevel, numberOfYTilesAtLevel } from "../geo/tiling";
import { fbm } from "../util/noise";

export const GLOBE_RADIUS = 100;
const SCALE = GLOBE_RADIUS / SEMI_MAJOR_AXIS;

/** ECEF metres -> Babylon scene units (globe centred on the origin). */
export function ecefToBabylon(x: number, y: number, z: number): Vector3 {
  return new Vector3(x * SCALE, z * SCALE, y * SCALE);
}

/** Babylon globe point -> WGS84 geodetic (inverse of ecefToBabylon). */
export function babylonToLatLon(point: Vector3): GeodeticPosition {
  const ecef = { x: point.x / SCALE, y: point.z / SCALE, z: point.y / SCALE };
  return ecefToGeodetic(ecef.x, ecef.y, ecef.z);
}

/** Stitch one imagery level into a canvas (row 0 of the canvas = north). */
export async function buildGlobeCanvas(
  client: TileClient,
  level: number,
  onProgress?: (done: number, total: number) => void,
): Promise<HTMLCanvasElement> {
  const nx = numberOfXTilesAtLevel(level);
  const ny = numberOfYTilesAtLevel(level);
  const canvas = document.createElement("canvas");
  canvas.width = nx * 256;
  canvas.height = ny * 256;
  const ctx = canvas.getContext("2d");
  if (ctx === null) {
    throw new Error("2D canvas context unavailable for globe imagery stitching.");
  }

  const total = nx * ny;
  let done = 0;
  const jobs: Promise<void>[] = [];
  // The Natural Earth pack is pure grayscale shaded relief, so a saturation
  // lift would change nothing. Colour is applied afterwards from the
  // land-cover grid (colorizeGlobeCanvas in globeColors.ts); the mild
  // contrast lift below only deepens the relief shading. Appearance only.
  try {
    ctx.filter = "saturate(1.32) contrast(1.04)";
  } catch {
    // ctx.filter unsupported: stitch unfiltered.
  }

  for (let y = 0; y < ny; y++) {
    for (let x = 0; x < nx; x++) {
      const tileX = x;
      const tileY = y;
      jobs.push(
        (async () => {
          const bytes = await client.fetchBytes("imagery", level, tileX, tileY);
          const bitmap = await bytesToImageBitmap(bytes);
          // Pack y grows northward from -90; canvas row 0 is north.
          ctx.drawImage(bitmap, tileX * 256, (ny - 1 - tileY) * 256);
          bitmap.close();
          done++;
          onProgress?.(done, total);
        })(),
      );
    }
  }

  await Promise.all(jobs);
  try {
    ctx.filter = "none";
  } catch {
    // ignore
  }
  return canvas;
}

async function bytesToImageBitmap(bytes: Uint8Array): Promise<ImageBitmap> {
  const blob = new Blob([bytes as BlobPart], { type: "image/jpeg" });
  return createImageBitmap(blob);
}

interface SphereArrays {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  indices: Uint32Array;
}

/**
 * Parametric ellipsoid grid. Columns run lon -180..180 inclusive (seam
 * vertices duplicated so u=0 and u=1 both exist), rows lat -90..90.
 * v=0 at the north pole, matching a Babylon texture with invertY (the
 * canvas top is north). Normals are the normalised position direction,
 * which for a 0.3%-flattened ellipsoid is visually exact here.
 */
function buildEllipsoidArrays(lonSteps: number, latSteps: number): SphereArrays {
  const cols = lonSteps + 1;
  const rows = latSteps + 1;
  const positions = new Float32Array(cols * rows * 3);
  const normals = new Float32Array(cols * rows * 3);
  const uvs = new Float32Array(cols * rows * 2);

  let p = 0;
  let n = 0;
  let t = 0;
  for (let j = 0; j < rows; j++) {
    const lat = -90 + (180 * j) / latSteps;
    for (let i = 0; i < cols; i++) {
      const lon = -180 + (360 * i) / lonSteps;
      const ecef = geodeticToEcef(lat, lon, 0);
      const bx = ecef.x * SCALE;
      const by = ecef.z * SCALE;
      const bz = ecef.y * SCALE;
      positions[p++] = bx;
      positions[p++] = by;
      positions[p++] = bz;

      const len = Math.hypot(bx, by, bz) || 1;
      normals[n++] = bx / len;
      normals[n++] = by / len;
      normals[n++] = bz / len;

      uvs[t++] = i / lonSteps;
      uvs[t++] = 1 - j / latSteps;
    }
  }

  const indices = new Uint32Array(lonSteps * latSteps * 6);
  let k = 0;
  for (let j = 0; j < latSteps; j++) {
    for (let i = 0; i < lonSteps; i++) {
      const a = j * cols + i;
      const b = a + 1;
      const c = a + cols;
      const d = c + 1;
      indices[k++] = a;
      indices[k++] = b;
      indices[k++] = c;
      indices[k++] = b;
      indices[k++] = d;
      indices[k++] = c;
    }
  }

  return { positions, normals, uvs, indices };
}

/** Create the globe mesh with a stitched-imagery StandardMaterial. */
export function createGlobeMesh(scene: Scene, canvas: HTMLCanvasElement): Mesh {
  // Babylon 8 removed CanvasTexture; DynamicTexture accepts a canvas directly.
  // invertY: true so UV v=0 samples the top of the canvas (the north pole row).
  const texture = new DynamicTexture(
    "globe-imagery",
    canvas,
    scene,
    true,
    Texture.TRILINEAR_SAMPLINGMODE,
    Engine.TEXTUREFORMAT_RGBA,
    true,
  );
  texture.hasAlpha = false;
  // Babylon 8 DynamicTexture does not upload a pre-drawn canvas by itself;
  // without update() the texture stays not-ready and the globe renders black.
  texture.update();
  // Orientation correction, verified against live browser captures: with a
  // canvas-backed DynamicTexture this Babylon version samples the image
  // vertically flipped relative to our UV convention (north pole v=0 must
  // sample the canvas top/north row). Flipping V via the texture transform
  // puts north up; U needs no flip now that the geometry mapping (x, z, y)
  // places east toward +Z/screen-right. Verified end-to-end in the browser:
  // at lon 0 the view shows Africa/Europe/Asia correctly and correctly NOT
  // mirrored, and after rotating to the Americas the centre readout reads
  // ~134W over North America (not +134E).
  texture.vScale = -1;
  texture.vOffset = 1;
  texture.wrapU = Texture.CLAMP_ADDRESSMODE;
  texture.wrapV = Texture.CLAMP_ADDRESSMODE;

  const material = new StandardMaterial("globe-material", scene);
  material.diffuseTexture = texture;
  material.specularColor = new Color3(0.09, 0.1, 0.11);
  material.backFaceCulling = false;

  const mesh = new Mesh("globe", scene);
  const data = buildEllipsoidArrays(180, 90);
  const vertexData = new VertexData();
  vertexData.positions = data.positions;
  vertexData.normals = data.normals;
  vertexData.uvs = data.uvs;
  vertexData.indices = data.indices;
  vertexData.applyToMesh(mesh);
  mesh.material = material;
  mesh.isPickable = true;
  return mesh;
}

export interface GlobeSky {
  clouds: Mesh;
}

/**
 * Procedural equirect cloud layer for the globe. (An earlier fresnel
 * atmosphere shell was removed: with this ellipsoid winding it occluded
 * the planet under Babylon 8 culling in both orientations — see audit.)
 * The cloud texture is generated from tileable fbm (period-wrapped in u so
 * the lon seam is invisible); the glow is the classic back-side fresnel
 * shell. Both are pure presentation layers over the imagery globe.
 */
export function createGlobeSky(scene: Scene): GlobeSky {
  const data = buildEllipsoidArrays(120, 60);

  // --- cloud layer ---------------------------------------------------------
  const cw = 768;
  const ch = 384;
  const cloudCanvas = document.createElement("canvas");
  cloudCanvas.width = cw;
  cloudCanvas.height = ch;
  const cctx = cloudCanvas.getContext("2d");
  if (cctx !== null) {
    const image = cctx.createImageData(cw, ch);
    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < cw; x++) {
        const u = (x / cw) * 9;
        const v = fbm(u, (y / ch) * 4.5, 3311, 5, 9, 9);
        const cov = Math.min(1, Math.max(0, (v - 0.52) / 0.24));
        const i = (y * cw + x) * 4;
        const shade = 205 + v * 50;
        image.data[i] = shade;
        image.data[i + 1] = shade;
        image.data[i + 2] = Math.min(255, shade + 8);
        image.data[i + 3] = cov * 235;
      }
    }
    cctx.putImageData(image, 0, 0);
  }
  const cloudTex = new DynamicTexture("globe-clouds", cloudCanvas, scene, true);
  cloudTex.hasAlpha = true;
  cloudTex.wrapU = Texture.WRAP_ADDRESSMODE;
  cloudTex.wrapV = Texture.CLAMP_ADDRESSMODE;
  cloudTex.vScale = -1;
  cloudTex.vOffset = 1;
  cloudTex.update();

  const cloudMat = new StandardMaterial("globe-cloud-mat", scene);
  cloudMat.diffuseTexture = cloudTex;
  cloudMat.useAlphaFromDiffuseTexture = true;
  cloudMat.disableLighting = true;
  cloudMat.alpha = 0.9;
  cloudMat.emissiveColor = new Color3(1, 1, 1);
  cloudMat.specularColor = Color3.Black();

  const clouds = new Mesh("globe-clouds-mesh", scene);
  const cloudData = new VertexData();
  cloudData.positions = data.positions;
  cloudData.normals = data.normals;
  cloudData.uvs = data.uvs;
  cloudData.indices = data.indices;
  cloudData.applyToMesh(clouds);
  clouds.material = cloudMat;
  clouds.scaling = new Vector3(1.012, 1.012, 1.012);
  clouds.isPickable = false;

  return { clouds };
}

/** Small marker sphere dropped at the selected geographic point. */
export function createMarker(scene: Scene): Mesh {
  const mesh = new Mesh("selection-marker", scene);
  const data = buildEllipsoidArrays(24, 16);
  const vertexData = new VertexData();
  vertexData.positions = data.positions;
  vertexData.normals = data.normals;
  vertexData.uvs = data.uvs;
  vertexData.indices = data.indices;
  vertexData.applyToMesh(mesh);

  const material = new StandardMaterial("marker-material", scene);
  material.emissiveColor = new Color3(1.0, 0.45, 0.1);
  material.diffuseColor = new Color3(0.85, 0.38, 0.07);
  material.backFaceCulling = false;
  mesh.material = material;
  mesh.scaling = new Vector3(0.018, 0.018, 0.018);
  mesh.setEnabled(false);
  mesh.isPickable = false;
  return mesh;
}

/** Lat/lon text like "17.3850° N, 78.4867° E" (or "—" when unknown). */
export function formatLatLon(latitude: number, longitude: number): string {
  const la = `${Math.abs(latitude).toFixed(4)}° ${latitude >= 0 ? "N" : "S"}`;
  const lo = `${Math.abs(longitude).toFixed(4)}° ${longitude >= 0 ? "E" : "W"}`;
  return `${la}, ${lo}`;
}
