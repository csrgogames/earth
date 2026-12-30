// EARTH (web) - third-person explorer character + locomotion.
//
// A stylised but fully articulated figure (capsule limbs with hip/shoulder
// pivots, knee/elbow bends) animated procedurally: walk/run limb swing,
// body bob, forward lean, idle breathing, jump tuck. Physics is simple and
// robust: gravity, ground clamp from the terrain sampler, slope-step limit
// (no climbing cliffs), circle push-out from trees/rocks, and wading at
// sea level when the ground is below the water plane.

import {
  Color3,
  Mesh,
  MeshBuilder,
  Scene,
  StandardMaterial,
  TransformNode,
  Vector3,
} from "@babylonjs/core";
import type { Obstacle } from "../scene/vegetation";
import type { ProceduralTextures } from "../scene/proceduralTextures";
import { clamp } from "../geo/geodesy";

export interface PlayerFrameInput {
  /** Desired horizontal direction in world ENU-Babylon axes (x east, z -north-ish), unit or zero. */
  wishDirX: number;
  wishDirZ: number;
  run: boolean;
  jumpPressed: boolean;
}

export interface PlayerFrameResult {
  position: Vector3;
  speed: number;
  grounded: boolean;
  inWater: boolean;
  moving: boolean;
}

const WALK_SPEED = 3.6;
const RUN_SPEED = 8.2;
const GRAVITY = 19;
const JUMP_VELOCITY = 7.4;
const PLAYER_RADIUS = 0.34;

function limb(
  scene: Scene,
  name: string,
  parent: TransformNode,
  pos: Vector3,
  radius: number,
  length: number,
  mat: StandardMaterial,
): TransformNode {
  const pivot = new TransformNode(`${name}-pivot`, scene);
  pivot.parent = parent;
  pivot.position = pos;
  const seg = MeshBuilder.CreateCapsule(name, { radius, height: length, tessellation: 10 }, scene);
  seg.material = mat;
  seg.parent = pivot;
  seg.position.y = -length / 2 + radius * 0.4;
  return pivot;
}

export class Player {
  readonly root: TransformNode;
  /** Current position in Babylon ENU coords (x east, y up m, z = -north). */
  position: Vector3;
  yaw = 0; // facing, Babylon rotation.y (0 = facing -Z = north)

  private readonly hips: TransformNode;
  private readonly torso: Mesh;
  private readonly headPivot: TransformNode;
  private readonly armL: TransformNode;
  private readonly armR: TransformNode;
  private readonly foreL: TransformNode;
  private readonly foreR: TransformNode;
  private readonly legL: TransformNode;
  private readonly legR: TransformNode;
  private readonly shinL: TransformNode;
  private readonly shinR: TransformNode;

  private velX = 0;
  private velZ = 0;
  private velY = 0;
  private grounded = true;
  private phase = 0;
  private speedSmooth = 0;
  private time = 0;
  private wasInWater = false;

  constructor(scene: Scene, textures: ProceduralTextures, spawn: Vector3) {
    const mat = (name: string, rgb: [number, number, number], cloth = false): StandardMaterial => {
      const m = new StandardMaterial(name, scene);
      m.diffuseColor = new Color3(rgb[0], rgb[1], rgb[2]);
      m.specularColor = new Color3(0.08, 0.08, 0.08);
      if (cloth) {
        m.bumpTexture = textures.groundDetail;
      }
      return m;
    };
    const skin = mat("earth-skin", [0.85, 0.62, 0.42]);
    const shirt = mat("earth-shirt", [0.16, 0.56, 0.52], true);
    const pants = mat("earth-pants", [0.22, 0.32, 0.45], true);
    const shoe = mat("earth-shoes", [0.9, 0.88, 0.84]);
    const capMat = mat("earth-cap", [0.89, 0.34, 0.28], true);
    const hair = mat("earth-hair", [0.23, 0.16, 0.12]);

    this.root = new TransformNode("earth-player", scene);
    this.position = spawn.clone();
    this.root.position = spawn;

    // Hips group (bobs and leans).
    this.hips = new TransformNode("earth-player-hips", scene);
    this.hips.parent = this.root;
    this.hips.position.y = 0.98;

    const pelvis = MeshBuilder.CreateCapsule(
      "earth-pelvis",
      { radius: 0.155, height: 0.34, tessellation: 12 },
      scene,
    );
    pelvis.material = pants;
    pelvis.parent = this.hips;
    pelvis.position.y = 0.02;
    pelvis.rotation.z = Math.PI / 2;
    pelvis.scaling = new Vector3(1, 0.82, 0.9);

    this.torso = MeshBuilder.CreateCapsule(
      "earth-torso",
      { radius: 0.175, height: 0.62, tessellation: 14 },
      scene,
    );
    this.torso.material = shirt;
    this.torso.parent = this.hips;
    this.torso.position.y = 0.42;

    // Head.
    this.headPivot = new TransformNode("earth-head-pivot", scene);
    this.headPivot.parent = this.hips;
    this.headPivot.position.y = 0.78;
    const head = MeshBuilder.CreateSphere("earth-head", { diameter: 0.235, segments: 18 }, scene);
    head.material = skin;
    head.parent = this.headPivot;
    head.position.y = 0.1;
    const hairCap = MeshBuilder.CreateSphere("earth-hair", { diameter: 0.245, segments: 18 }, scene);
    hairCap.material = hair;
    hairCap.parent = this.headPivot;
    hairCap.position = new Vector3(0, 0.13, 0.018);
    hairCap.scaling = new Vector3(1, 0.82, 1);
    const cap = MeshBuilder.CreateSphere("earth-cap", { diameter: 0.26, segments: 18 }, scene);
    cap.material = capMat;
    cap.parent = this.headPivot;
    cap.position = new Vector3(0, 0.16, 0.01);
    cap.scaling = new Vector3(1, 0.55, 1);
    const brim = MeshBuilder.CreateDisc("earth-cap-brim", { radius: 0.11, tessellation: 18 }, scene);
    brim.material = capMat;
    brim.parent = this.headPivot;
    brim.position = new Vector3(0, 0.185, -0.16);
    brim.rotation.x = Math.PI / 2 - 0.18;

    // Arms: shoulder pivot -> upper arm -> elbow pivot -> forearm (+hand).
    const mkArm = (side: 1 | -1, name: string): [TransformNode, TransformNode] => {
      const shoulder = limb(scene, `${name}-upper`, this.hips, new Vector3(side * 0.235, 0.62, 0), 0.055, 0.34, shirt);
      const elbow = new TransformNode(`${name}-elbow`, scene);
      elbow.parent = shoulder;
      elbow.position.y = -0.32;
      const fore = MeshBuilder.CreateCapsule(`${name}-fore`, { radius: 0.045, height: 0.3, tessellation: 10 }, scene);
      fore.material = skin;
      fore.parent = elbow;
      fore.position.y = -0.14;
      const hand = MeshBuilder.CreateSphere(`${name}-hand`, { diameter: 0.085, segments: 10 }, scene);
      hand.material = skin;
      hand.parent = elbow;
      hand.position.y = -0.3;
      return [shoulder, elbow];
    };
    const [aL, eL] = mkArm(-1, "arm-l");
    const [aR, eR] = mkArm(1, "arm-r");
    this.armL = aL;
    this.armR = aR;
    this.foreL = eL;
    this.foreR = eR;

    // Legs: hip pivot -> thigh -> knee pivot -> shin (+shoe).
    const mkLeg = (side: 1 | -1, name: string): [TransformNode, TransformNode] => {
      const hip = limb(scene, `${name}-thigh`, this.hips, new Vector3(side * 0.105, -0.02, 0), 0.07, 0.46, pants);
      const knee = new TransformNode(`${name}-knee`, scene);
      knee.parent = hip;
      knee.position.y = -0.44;
      const shin = MeshBuilder.CreateCapsule(`${name}-shin`, { radius: 0.052, height: 0.42, tessellation: 10 }, scene);
      shin.material = pants;
      shin.parent = knee;
      shin.position.y = -0.2;
      const shoeMesh = MeshBuilder.CreateBox(`${name}-shoe`, { width: 0.09, height: 0.06, depth: 0.24 }, scene);
      shoeMesh.material = shoe;
      shoeMesh.parent = knee;
      shoeMesh.position = new Vector3(0, -0.44, -0.045);
      return [hip, knee];
    };
    const [lL, kL] = mkLeg(-1, "leg-l");
    const [lR, kR] = mkLeg(1, "leg-r");
    this.legL = lL;
    this.legR = lR;
    this.shinL = kL;
    this.shinR = kR;
  }

  /** Teleport (used on (re)spawn / patch recentre): keeps velocity sane. */
  placeAt(pos: Vector3, yaw?: number): void {
    this.position.copyFrom(pos);
    if (yaw !== undefined) {
      this.yaw = yaw;
    }
    this.velX = 0;
    this.velZ = 0;
    this.velY = 0;
    this.root.position.copyFrom(pos);
  }

  /**
   * Advance one frame. `groundHeightAt(x, z)` returns the effective ground
   * height at a Babylon-ENU position (already wading-adjusted by caller).
   */
  update(
    dt: number,
    input: PlayerFrameInput,
    groundHeightAt: (x: number, z: number) => number,
    obstacles: Obstacle[],
    cameraYaw: number,
    inWaterAt: (x: number, z: number) => boolean,
  ): PlayerFrameResult {
    const step = Math.min(dt, 0.05);
    this.time += step;

    const targetSpeed = input.run ? RUN_SPEED : WALK_SPEED;
    const hasWish = Math.abs(input.wishDirX) + Math.abs(input.wishDirZ) > 0.001;
    const wishX = hasWish ? input.wishDirX * targetSpeed : 0;
    const wishZ = hasWish ? input.wishDirZ * targetSpeed : 0;
    const accel = 1 - Math.exp(-9 * step);
    this.velX += (wishX - this.velX) * accel;
    this.velZ += (wishZ - this.velZ) * accel;

    const groundNow = groundHeightAt(this.position.x, this.position.z);

    // Horizontal move with step-height limit (can't climb cliffs face-first).
    let nextX = this.position.x + this.velX * step;
    let nextZ = this.position.z + this.velZ * step;
    if (this.grounded || this.velY <= 0) {
      const rise = groundHeightAt(nextX, nextZ) - groundNow;
      if (rise > 0.85) {
        // Try sliding along each axis.
        if (groundHeightAt(nextX, this.position.z) - groundNow <= 0.85) {
          nextZ = this.position.z;
          this.velZ = 0;
        } else if (groundHeightAt(this.position.x, nextZ) - groundNow <= 0.85) {
          nextX = this.position.x;
          this.velX = 0;
        } else {
          nextX = this.position.x;
          nextZ = this.position.z;
          this.velX = 0;
          this.velZ = 0;
        }
      }
    }
    this.position.x = nextX;
    this.position.z = nextZ;

    // Tree/rock push-out.
    for (const o of obstacles) {
      const dx = this.position.x - o.x;
      const dz = this.position.z - o.z;
      const rr = o.r + PLAYER_RADIUS;
      const d2 = dx * dx + dz * dz;
      if (d2 < rr * rr && d2 > 1e-8) {
        const d = Math.sqrt(d2);
        const push = rr - d;
        this.position.x += (dx / d) * push;
        this.position.z += (dz / d) * push;
      }
    }

    // Vertical.
    if (input.jumpPressed && this.grounded) {
      this.velY = JUMP_VELOCITY;
      this.grounded = false;
    }
    this.velY -= GRAVITY * step;
    this.position.y += this.velY * step;
    const groundHere = groundHeightAt(this.position.x, this.position.z);
    if (this.position.y <= groundHere) {
      this.position.y = groundHere;
      this.velY = 0;
      this.grounded = true;
    } else if (this.position.y - groundHere > 0.02) {
      this.grounded = false;
    }

    const hSpeed = Math.hypot(this.velX, this.velZ);
    this.speedSmooth += (hSpeed - this.speedSmooth) * (1 - Math.exp(-8 * step));
    const inWater = inWaterAt(this.position.x, this.position.z) && this.grounded;
    this.wasInWater = inWater;

    // Facing: turn toward movement direction (shortest arc).
    if (hSpeed > 0.4) {
      const targetYaw = Math.atan2(-this.velX, -this.velZ);
      let diff = targetYaw - this.yaw;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      this.yaw += diff * (1 - Math.exp(-10 * step));
    }

    this.animate(step, hSpeed, inWater, cameraYaw);
    this.root.position.copyFrom(this.position);
    this.root.rotation.y = this.yaw;

    return {
      position: this.position.clone(),
      speed: hSpeed,
      grounded: this.grounded,
      inWater,
      moving: hSpeed > 0.3,
    };
  }

  private animate(dt: number, hSpeed: number, inWater: boolean, cameraYaw: number): void {
    const runFactor = clamp((this.speedSmooth - WALK_SPEED) / (RUN_SPEED - WALK_SPEED), 0, 1);
    const moveFactor = clamp(this.speedSmooth / WALK_SPEED, 0, 1.6);
    const airborne = !this.grounded;

    // Stride phase advances with distance travelled.
    this.phase += dt * (2.2 + this.speedSmooth * 1.55) * (airborne ? 0.25 : 1);
    const ph = this.phase;
    const swing = Math.sin(ph);
    const swingOpp = Math.sin(ph + Math.PI);

    const legAmp = airborne ? 0.2 : 0.32 + runFactor * 0.38;
    const armAmp = airborne ? 0.25 : 0.24 + runFactor * 0.42;

    if (airborne) {
      // Jump tuck.
      this.legL.rotation.x = 0.55;
      this.legR.rotation.x = -0.25;
      this.shinL.rotation.x = -0.95;
      this.shinR.rotation.x = -0.35;
      this.armL.rotation.x = -0.7;
      this.armR.rotation.x = 0.5;
      this.armL.rotation.z = 0.35;
      this.armR.rotation.z = -0.35;
      this.foreL.rotation.x = -0.5;
      this.foreR.rotation.x = -0.4;
    } else if (moveFactor > 0.04) {
      this.legL.rotation.x = swing * legAmp;
      this.legR.rotation.x = swingOpp * legAmp;
      this.shinL.rotation.x = -Math.max(0, Math.sin(ph + Math.PI * 0.65)) * (0.25 + runFactor * 0.75) * legAmp * 2.2;
      this.shinR.rotation.x = -Math.max(0, Math.sin(ph + Math.PI * 1.65)) * (0.25 + runFactor * 0.75) * legAmp * 2.2;
      this.armL.rotation.x = swingOpp * armAmp;
      this.armR.rotation.x = swing * armAmp;
      this.armL.rotation.z = 0.08;
      this.armR.rotation.z = -0.08;
      this.foreL.rotation.x = -0.45 - Math.max(0, swing) * 0.35;
      this.foreR.rotation.x = -0.45 - Math.max(0, swingOpp) * 0.35;
    } else {
      // Idle: settle to neutral with breathing.
      const settle = 1 - Math.exp(-8 * dt);
      const breathe = Math.sin(this.time * 1.7) * 0.02;
      this.legL.rotation.x *= 1 - settle;
      this.legR.rotation.x *= 1 - settle;
      this.shinL.rotation.x *= 1 - settle;
      this.shinR.rotation.x *= 1 - settle;
      this.armL.rotation.x = breathe;
      this.armR.rotation.x = -breathe;
      this.armL.rotation.z = 0.07 + breathe * 0.4;
      this.armR.rotation.z = -0.07 - breathe * 0.4;
      this.foreL.rotation.x = -0.18;
      this.foreR.rotation.x = -0.18;
    }

    // Hips bob + forward lean with speed; slight sway.
    const bob = airborne ? 0 : Math.abs(Math.cos(ph)) * 0.045 * moveFactor + Math.sin(this.time * 1.7) * 0.008 * (1 - moveFactor);
    this.hips.position.y = 0.98 + bob + (inWater ? Math.sin(this.time * 2.2) * 0.03 : 0);
    this.hips.rotation.x = clamp(moveFactor * 0.1 + runFactor * 0.12, 0, 0.26) * (airborne ? 0.4 : 1);
    this.hips.rotation.z = airborne ? 0 : Math.sin(ph) * 0.045 * moveFactor;
    this.hips.rotation.y = airborne ? 0 : Math.sin(ph) * 0.06 * moveFactor;

    // Head: glance toward the camera a little (keeps the figure feeling alive).
    let glance = cameraYaw - this.yaw;
    while (glance > Math.PI) glance -= Math.PI * 2;
    while (glance < -Math.PI) glance += Math.PI * 2;
    this.headPivot.rotation.y = clamp(glance * 0.45, -0.85, 0.85);
    this.headPivot.rotation.x = airborne ? -0.12 : clamp(-moveFactor * 0.05, -0.1, 0.05);
  }

  get isInWater(): boolean {
    return this.wasInWater;
  }
}
