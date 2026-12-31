// EARTH (web) - sky dome, sun/moon billboards and drifting clouds.
//
// The dome is a large inward-facing sphere with a canvas gradient + star
// field, repainted only when the solar altitude moves enough to matter.
// It (plus the sun/moon billboards) follows the camera focus so the sky
// feels endless while the ground is a local ENU patch. Clouds are anchored
// to the world (they drift with a light wind and wrap inside a disc).

import {
  Color3,
  DynamicTexture,
  Engine,
  Mesh,
  MeshBuilder,
  Scene,
  StandardMaterial,
  TransformNode,
  Vector3,
  VertexData,
} from "@babylonjs/core";
import { EnvironmentState } from "./environment";
import type { ProceduralTextures } from "./proceduralTextures";
import { clamp } from "../geo/geodesy";
import { mulberry32 } from "../util/noise";

const DOME_RADIUS = 3400;
const SKY_DISTANCE = 3000;

export class SkyRig {
  private readonly group: TransformNode;
  private readonly domeTexture: DynamicTexture;
  private readonly domeCanvas: HTMLCanvasElement;
  private readonly domeCtx: CanvasRenderingContext2D;
  private readonly sunMesh: Mesh;
  private readonly sunMaterial: StandardMaterial;
  private readonly moonMesh: Mesh;
  private readonly moonMaterial: StandardMaterial;
  private readonly cloudGroup: TransformNode;
  private readonly cloudMeshes: Mesh[] = [];
  private readonly cloudVelocities: Float32Array;
  private lastAltPainted = Number.NaN;
  private lastStarPainted = -1;
  private elapsed = 0;

  constructor(scene: Scene, textures: ProceduralTextures, cloudCount: number) {
    this.group = new TransformNode("earth-sky", scene);

    // --- dome -------------------------------------------------------------
    this.domeCanvas = document.createElement("canvas");
    this.domeCanvas.width = 1024;
    this.domeCanvas.height = 512;
    const ctx = this.domeCanvas.getContext("2d");
    if (!ctx) {
      throw new Error("2D canvas context unavailable");
    }
    this.domeCtx = ctx;
    this.domeTexture = new DynamicTexture("earth-sky-dome", this.domeCanvas, scene, false);
    this.domeTexture.wrapU = 1; // WRAP

    const domeMat = new StandardMaterial("earth-sky-mat", scene);
    domeMat.disableLighting = true;
    domeMat.diffuseTexture = this.domeTexture;
    domeMat.diffuseColor = Color3.Black();
    domeMat.emissiveTexture = this.domeTexture;
    domeMat.emissiveColor = new Color3(1, 1, 1);
    domeMat.specularColor = Color3.Black();

    const dome = MeshBuilder.CreateSphere(
      "earth-sky-dome-mesh",
      { diameter: DOME_RADIUS * 2, segments: 32 },
      scene,
    );
    dome.material = domeMat;
    dome.sideOrientation = VertexData.BACKSIDE;
    dome.isPickable = false;
    dome.parent = this.group;
    dome.alwaysSelectAsActiveMesh = true;

    // --- sun billboard ------------------------------------------------------
    this.sunMaterial = new StandardMaterial("earth-sun-mat", scene);
    this.sunMaterial.disableLighting = true;
    this.sunMaterial.diffuseTexture = textures.sunGlow;
    this.sunMaterial.diffuseColor = Color3.Black();
    this.sunMaterial.emissiveTexture = textures.sunGlow;
    this.sunMaterial.emissiveColor = new Color3(1, 0.92, 0.75);
    this.sunMaterial.alphaMode = Engine.ALPHA_ADD;
    this.sunMaterial.disableDepthWrite = true;
    this.sunMaterial.specularColor = Color3.Black();
    this.sunMesh = MeshBuilder.CreatePlane("earth-sun", { size: 620 }, scene);
    this.sunMesh.material = this.sunMaterial;
    this.sunMesh.billboardMode = Mesh.BILLBOARDMODE_ALL;
    this.sunMesh.isPickable = false;
    this.sunMesh.parent = this.group;
    this.sunMesh.alwaysSelectAsActiveMesh = true;

    // --- moon billboard -----------------------------------------------------
    this.moonMaterial = new StandardMaterial("earth-moon-mat", scene);
    this.moonMaterial.disableLighting = true;
    this.moonMaterial.diffuseTexture = textures.moonDisc;
    this.moonMaterial.diffuseColor = Color3.Black();
    this.moonMaterial.emissiveTexture = textures.moonDisc;
    this.moonMaterial.emissiveColor = new Color3(0.85, 0.9, 1.0);
    this.moonMaterial.alphaMode = Engine.ALPHA_COMBINE;
    this.moonMaterial.disableDepthWrite = true;
    this.moonMaterial.specularColor = Color3.Black();
    this.moonMesh = MeshBuilder.CreatePlane("earth-moon-mesh", { size: 250 }, scene);
    this.moonMesh.material = this.moonMaterial;
    this.moonMesh.billboardMode = Mesh.BILLBOARDMODE_ALL;
    this.moonMesh.isPickable = false;
    this.moonMesh.parent = this.group;
    this.moonMesh.alwaysSelectAsActiveMesh = true;

    // --- clouds -------------------------------------------------------------
    this.cloudGroup = new TransformNode("earth-clouds", scene);
    const cloudRand = mulberry32(20240);
    this.cloudVelocities = new Float32Array(cloudCount * 2);
    const cloudMats: StandardMaterial[] = [];
    for (let m = 0; m < 3; m++) {
      const mat = new StandardMaterial(`earth-cloud-mat-${m}`, scene);
      mat.disableLighting = true;
      // Colour via the EMISSIVE path, alpha via diffuse. Bisected live in
      // QA round m2: the unlit diffuse path renders ~5x darker than the
      // emissive path for the same texture/diffuseColor in this Babylon
      // version (dome + sun billboards already use emissive, correctly).
      mat.diffuseTexture = textures.cloudPuff;
      mat.diffuseColor = Color3.Black();
      mat.emissiveTexture = textures.cloudPuff;
      mat.emissiveColor = new Color3(1, 1, 1);
      mat.specularColor = Color3.Black();
      mat.disableDepthWrite = true;
      mat.alphaMode = Engine.ALPHA_COMBINE;
      cloudMats.push(mat);
    }
    for (let i = 0; i < cloudCount; i++) {
      const w = 150 + cloudRand() * 260;
      const cloud = MeshBuilder.CreatePlane(`earth-cloud-${i}`, { width: w, height: w * 0.4 }, scene);
      const mat = cloudMats[i % cloudMats.length] as StandardMaterial;
      // Clone opacity per mesh via alpha on material is shared; vary by
      // scaling the texture offset instead — simpler: 3 shared opacities.
      cloud.material = mat;
      cloud.billboardMode = Mesh.BILLBOARDMODE_ALL;
      cloud.isPickable = false;
      const ang = cloudRand() * Math.PI * 2;
      const rad = 350 + cloudRand() * 2300;
      cloud.position = new Vector3(
        Math.cos(ang) * rad,
        400 + cloudRand() * 260,
        Math.sin(ang) * rad,
      );
      cloud.parent = this.cloudGroup;
      this.cloudMeshes.push(cloud);
      this.cloudVelocities[i * 2] = 2.2 + cloudRand() * 2.4; // drift +x m/s
      this.cloudVelocities[i * 2 + 1] = (cloudRand() - 0.5) * 0.5;
    }
    (this.cloudGroup as TransformNode).metadata = { tint: new Color3(1, 1, 1) };
  }

  /** Anchor the cloud disc (call when the ground patch recentres). */
  anchorClouds(centre: Vector3): void {
    this.cloudGroup.position.copyFrom(centre);
  }

  update(state: EnvironmentState, focus: Vector3, dtSeconds: number): void {
    this.elapsed += dtSeconds;
    this.group.position.copyFrom(focus);

    const p = state.palette;
    const alt = state.sunAltitude;

    // Sun billboard: at the true solar direction, additive glow.
    this.sunMesh.position.copyFrom(state.sunDirection.scale(SKY_DISTANCE));
    const sunVis = clamp((alt + 7) / 6, 0, 1);
    this.sunMesh.setEnabled(sunVis > 0.01);
    if (sunVis > 0.01) {
      const warm = clamp(1 - Math.max(0, alt) / 22, 0, 1);
      this.sunMaterial.emissiveColor = p.sunColor
        .clone()
        .add(new Color3(0.25, 0.15, 0))
        .scale(1.15);
      void warm;
      const s = 620 * (1 + clamp(-alt, 0, 6) * 0.035);
      this.sunMesh.scaling = new Vector3(s / 620, s / 620, 1);
    }

    // Moon billboard: visible at night, brightness by phase.
    const moonDir = state.moonDirection;
    this.moonMesh.position.copyFrom(moonDir.scale(SKY_DISTANCE));
    const night = clamp(1 - (alt + 2) / 8, 0, 1);
    const moonVis = night * clamp(state.moon.altitudeDegrees / 4, 0, 1);
    this.moonMesh.setEnabled(moonVis > 0.02);
    if (moonVis > 0.02) {
      const b = (0.18 + 0.82 * state.moon.illumination) * moonVis;
      this.moonMaterial.emissiveColor = new Color3(b * 0.9, b * 0.95, b * 1.05);
      this.moonMaterial.diffuseColor = Color3.Black();
    }

    // Dome repaint only when the sky actually changes.
    const starBucket = Math.round(p.starAlpha * 20);
    if (
      Number.isNaN(this.lastAltPainted) ||
      Math.abs(alt - this.lastAltPainted) > 0.45 ||
      starBucket !== this.lastStarPainted
    ) {
      this.paintDome(state);
      this.lastAltPainted = alt;
      this.lastStarPainted = starBucket;
    }

    // Clouds drift and wrap within the disc.
    const windX = 3.4;
    for (let i = 0; i < this.cloudMeshes.length; i++) {
      const cloud = this.cloudMeshes[i] as Mesh;
      const vx = (this.cloudVelocities[i * 2] as number) + windX;
      const vz = this.cloudVelocities[i * 2 + 1] as number;
      cloud.position.x += vx * dtSeconds;
      cloud.position.z += vz * dtSeconds;
      const r2 = cloud.position.x * cloud.position.x + cloud.position.z * cloud.position.z;
      if (r2 > 2650 * 2650) {
        const len = Math.sqrt(r2);
        cloud.position.x = (-cloud.position.x / len) * 2450;
        cloud.position.z = (-cloud.position.z / len) * 2450;
      }
    }
    const tint = p.cloudTint;
    this.cloudGroup.metadata.tint = tint;
    for (const mesh of this.cloudMeshes) {
      const mat = mesh.material as StandardMaterial;
      mat.emissiveColor = tint.clone().scale(1.05);
    }
  }

  dispose(): void {
    for (const mesh of this.cloudMeshes) {
      mesh.material?.dispose();
      mesh.dispose();
    }
    this.cloudMeshes.length = 0;
    this.sunMesh.dispose();
    this.moonMesh.dispose();
    this.sunMaterial.dispose();
    this.moonMaterial.dispose();
    this.domeTexture.dispose();
    this.group.dispose();
    this.cloudGroup.dispose();
  }

  private paintDome(state: EnvironmentState): void {
    const ctx = this.domeCtx;
    const w = this.domeCanvas.width;
    const h = this.domeCanvas.height;
    const p = state.palette;
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    const zen = p.zenith;
    const hor = p.horizon;
    const below = hor.scale(0.78); // close to fogged distant terrain: no hard seam
    grad.addColorStop(0, css(zen));
    grad.addColorStop(0.4, css(zen.clone().add(hor).scale(0.5)));
    grad.addColorStop(0.52, css(hor));
    grad.addColorStop(0.58, css(hor.clone().scale(0.82)));
    grad.addColorStop(1, css(below.scale(0.6)));
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    if (p.starAlpha > 0.02) {
      const rand = mulberry32(98765);
      ctx.save();
      for (let i = 0; i < 850; i++) {
        const sx = rand() * w;
        const sy = Math.pow(rand(), 1.35) * h * 0.58;
        const bright = (0.25 + rand() * 0.75) * p.starAlpha;
        const r = rand() > 0.92 ? 1.8 : 1.0;
        const tint = rand();
        ctx.fillStyle =
          tint > 0.85
            ? `rgba(190,214,255,${bright})`
            : tint > 0.7
              ? `rgba(255,236,200,${bright})`
              : `rgba(255,255,255,${bright})`;
        ctx.fillRect(sx, sy, r, r);
      }
      ctx.restore();
    }
    this.domeTexture.update();
  }
}

function cssSafe(v: number): number {
  const n = Number.isFinite(v) ? clamp(v, 0, 1) : 0;
  return Math.round(n * 255);
}

function css(c: Color3): string {
  return `rgb(${cssSafe(c.r)},${cssSafe(c.g)},${cssSafe(c.b)})`;
}
