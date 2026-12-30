// EARTH (web) - third-person explorer character + locomotion.
//
// M3 rebuild: original stylised-realistic explorer built procedurally
// (no external model assets — see ASSET_CREDITS.md): tapered jacket torso
// with collar/shoulders/belt, rolled-sleeve arms with hands, khaki legs
// with boots, neck/head/ears/nose, hair + cap, and a framed backpack with
// lid, pocket, bedroll and straps. Fully articulated rig (hip/shoulder
// pivots, knee/elbow bends) animated procedurally: walk/run limb swing
// with stride-length-matched phase, body bob, forward lean, idle
// breathing, jump tuck / fall pose, and a landing dip on touchdown. Physics is simple and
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
  private readonly torso: TransformNode;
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
  private landTimer = 0;
  private landStrength = 0;

  constructor(scene: Scene, textures: ProceduralTextures, spawn: Vector3) {
    const mat = (
      name: string,
      rgb: [number, number, number],
      opts: { cloth?: boolean; specular?: number } = {},
    ): StandardMaterial => {
      const m = new StandardMaterial(name, scene);
      m.diffuseColor = new Color3(rgb[0], rgb[1], rgb[2]);
      const sp = opts.specular ?? 0.08;
      m.specularColor = new Color3(sp, sp, sp);
      if (opts.cloth) {
        m.bumpTexture = textures.groundDetail;
      }
      return m;
    };
    const skin = mat("earth-skin", [0.85, 0.62, 0.44], { specular: 0.18 });
    const shirt = mat("earth-shirt", [0.08, 0.23, 0.21], { cloth: true });
    shirt.specularColor = new Color3(0.05, 0.05, 0.05);
    const shirtDark = mat("earth-shirt-dark", [0.08, 0.28, 0.26], { cloth: true });
    const pants = mat("earth-pants", [0.33, 0.3, 0.22], { cloth: true });
    const boots = mat("earth-boots", [0.32, 0.20, 0.12], { specular: 0.28 });
    const capMat = mat("earth-cap", [0.36, 0.17, 0.13], { cloth: true });
    capMat.specularColor = new Color3(0.05, 0.05, 0.05);
    const hair = mat("earth-hair", [0.16, 0.11, 0.08], { specular: 0.22 });
    const pack = mat("earth-pack", [0.38, 0.42, 0.26], { cloth: true });
    const packDark = mat("earth-pack-dark", [0.27, 0.31, 0.19], { cloth: true });
    const strap = mat("earth-strap", [0.25, 0.18, 0.12]);

    this.root = new TransformNode("earth-player", scene);
    this.position = spawn.clone();
    this.root.position = spawn;

    // Hips group (bobs, leans, dips on landing). Hip height 0.95 m gives
    // ~1.83 m overall with the head below.
    this.hips = new TransformNode("earth-player-hips", scene);
    this.hips.parent = this.root;
    this.hips.position.y = 0.95;

    const pelvis = MeshBuilder.CreateCapsule(
      "earth-pelvis",
      { radius: 0.155, height: 0.34, tessellation: 12 },
      scene,
    );
    pelvis.material = pants;
    pelvis.parent = this.hips;
    pelvis.position.y = 0.03;
    pelvis.rotation.z = Math.PI / 2;
    pelvis.scaling = new Vector3(1, 0.82, 0.9);

    const belt = MeshBuilder.CreateCylinder(
      "earth-belt",
      { diameterTop: 0.34, diameterBottom: 0.35, height: 0.06, tessellation: 18 },
      scene,
    );
    belt.material = boots;
    belt.parent = this.hips;
    belt.position.y = 0.115;
    belt.scaling = new Vector3(1.02, 1, 0.82);

    // Torso group: tapered jacket, shoulder bar, collar, backpack, straps.
    this.torso = new TransformNode("earth-torso-group", scene);
    this.torso.parent = this.hips;

    const jacketSkirt = MeshBuilder.CreateCylinder(
      "earth-jacket-skirt",
      { diameterTop: 0.32, diameterBottom: 0.38, height: 0.20, tessellation: 18 },
      scene,
    );
    jacketSkirt.material = shirt;
    jacketSkirt.parent = this.torso;
    jacketSkirt.position.y = 0.22;
    jacketSkirt.scaling = new Vector3(1.06, 1, 0.78);

    const chest = MeshBuilder.CreateCapsule(
      "earth-torso",
      { radius: 0.175, height: 0.52, tessellation: 16 },
      scene,
    );
    chest.material = shirt;
    chest.parent = this.torso;
    chest.position.y = 0.42;
    chest.scaling = new Vector3(1.08, 1, 0.78);

    const shoulderBar = MeshBuilder.CreateCapsule(
      "earth-shoulders",
      { radius: 0.082, height: 0.44, tessellation: 12 },
      scene,
    );
    shoulderBar.material = shirt;
    shoulderBar.parent = this.torso;
    shoulderBar.position.y = 0.585;
    shoulderBar.rotation.z = Math.PI / 2;
    shoulderBar.scaling = new Vector3(1, 1, 0.8);

    const collar = MeshBuilder.CreateCylinder(
      "earth-collar",
      { diameterTop: 0.15, diameterBottom: 0.17, height: 0.07, tessellation: 14 },
      scene,
    );
    collar.material = shirtDark;
    collar.parent = this.torso;
    collar.position.y = 0.645;
    collar.scaling = new Vector3(1, 1, 0.85);

    // Backpack (character faces -Z, so the pack sits on +Z).
    const packGroup = new TransformNode("earth-backpack", scene);
    packGroup.parent = this.torso;
    packGroup.position = new Vector3(0, 0.40, 0.215);
    const packBody = MeshBuilder.CreateBox("earth-pack-body", { width: 0.33, height: 0.44, depth: 0.17 }, scene);
    packBody.material = pack;
    packBody.parent = packGroup;
    const packLid = MeshBuilder.CreateBox("earth-pack-lid", { width: 0.35, height: 0.10, depth: 0.19 }, scene);
    packLid.material = packDark;
    packLid.parent = packGroup;
    packLid.position.y = 0.26;
    const packPocket = MeshBuilder.CreateBox("earth-pack-pocket", { width: 0.22, height: 0.20, depth: 0.06 }, scene);
    packPocket.material = packDark;
    packPocket.parent = packGroup;
    packPocket.position = new Vector3(0, -0.04, 0.115);
    const bedroll = MeshBuilder.CreateCylinder(
      "earth-bedroll",
      { diameter: 0.11, height: 0.37, tessellation: 12 },
      scene,
    );
    bedroll.material = packDark;
    bedroll.parent = packGroup;
    bedroll.position.y = 0.345;
    bedroll.rotation.z = Math.PI / 2;
    for (const side of [-1, 1] as const) {
      const pouch = MeshBuilder.CreateBox(
        side < 0 ? "earth-pack-pouch-l" : "earth-pack-pouch-r",
        { width: 0.07, height: 0.16, depth: 0.12 },
        scene,
      );
      pouch.material = packDark;
      pouch.parent = packGroup;
      pouch.position = new Vector3(side * 0.20, -0.08, 0);
    }
    for (const side of [-1, 1] as const) {
      const pst = MeshBuilder.CreateBox(
        side < 0 ? "earth-pack-strap-l" : "earth-pack-strap-r",
        { width: 0.045, height: 0.46, depth: 0.02 },
        scene,
      );
      pst.material = strap;
      pst.parent = packGroup;
      pst.position = new Vector3(side * 0.09, 0.02, 0.152);
    }
    // Chest straps over the jacket front.
    for (const side of [-1, 1] as const) {
      const st = MeshBuilder.CreateBox(
        side < 0 ? "earth-strap-l" : "earth-strap-r",
        { width: 0.045, height: 0.26, depth: 0.018 },
        scene,
      );
      st.material = strap;
      st.parent = this.torso;
      st.position = new Vector3(side * 0.09, 0.44, -0.155);
      st.rotation.x = -0.08;
    }

    // Head: neck, shaped head, nose, ears, hair, cap with brim.
    this.headPivot = new TransformNode("earth-head-pivot", scene);
    this.headPivot.parent = this.hips;
    this.headPivot.position.y = 0.62;
    const neck = MeshBuilder.CreateCylinder(
      "earth-neck",
      { diameter: 0.095, height: 0.09, tessellation: 12 },
      scene,
    );
    neck.material = skin;
    neck.parent = this.headPivot;
    neck.position.y = 0.03;
    const head = MeshBuilder.CreateSphere("earth-head", { diameter: 0.235, segments: 20 }, scene);
    head.material = skin;
    head.parent = this.headPivot;
    head.position.y = 0.145;
    head.scaling = new Vector3(0.92, 1.12, 0.98);
    const nose = MeshBuilder.CreateBox("earth-nose", { width: 0.032, height: 0.05, depth: 0.035 }, scene);
    nose.material = skin;
    nose.parent = this.headPivot;
    nose.position = new Vector3(0, 0.115, -0.108);
    nose.rotation.x = 0.2;
    for (const side of [-1, 1] as const) {
      const ear = MeshBuilder.CreateSphere(
        side < 0 ? "earth-ear-l" : "earth-ear-r",
        { diameter: 0.045, segments: 10 },
        scene,
      );
      ear.material = skin;
      ear.parent = this.headPivot;
      ear.position = new Vector3(side * 0.104, 0.13, 0);
      ear.scaling = new Vector3(0.5, 1, 0.7);
    }
    const hairCap = MeshBuilder.CreateSphere("earth-hair", { diameter: 0.245, segments: 20 }, scene);
    hairCap.material = hair;
    hairCap.parent = this.headPivot;
    hairCap.position = new Vector3(0, 0.19, 0.045);
    hairCap.scaling = new Vector3(1.0, 0.92, 1.0);
    const cap = MeshBuilder.CreateCylinder(
      "earth-cap",
      { diameterTop: 0.20, diameterBottom: 0.245, height: 0.085, tessellation: 18 },
      scene,
    );
    cap.material = capMat;
    cap.parent = this.headPivot;
    cap.position.y = 0.25;
    const brim = MeshBuilder.CreateDisc("earth-cap-brim", { radius: 0.085, tessellation: 18 }, scene);
    brim.material = capMat;
    brim.parent = this.headPivot;
    brim.position = new Vector3(0, 0.212, -0.125);
    brim.rotation.x = Math.PI / 2 + 0.38;
    brim.scaling = new Vector3(1.05, 1, 0.9);

    // Arms: shoulder pivot -> sleeved upper arm -> elbow pivot ->
    // rolled sleeve + skin forearm + hand.
    const mkArm = (side: 1 | -1, name: string): [TransformNode, TransformNode] => {
      const shoulder = limb(scene, `${name}-upper`, this.hips, new Vector3(side * 0.24, 0.57, 0), 0.056, 0.34, shirt);
      const elbow = new TransformNode(`${name}-elbow`, scene);
      elbow.parent = shoulder;
      elbow.position.y = -0.30;
      const sleeve = MeshBuilder.CreateCapsule(`${name}-sleeve`, { radius: 0.048, height: 0.20, tessellation: 10 }, scene);
      sleeve.material = shirt;
      sleeve.parent = elbow;
      sleeve.position.y = -0.09;
      const foreSkin = MeshBuilder.CreateCapsule(`${name}-fore`, { radius: 0.040, height: 0.17, tessellation: 10 }, scene);
      foreSkin.material = skin;
      foreSkin.parent = elbow;
      foreSkin.position.y = -0.235;
      const hand = MeshBuilder.CreateBox(`${name}-hand`, { width: 0.05, height: 0.095, depth: 0.03 }, scene);
      hand.material = skin;
      hand.parent = elbow;
      hand.position.y = -0.355;
      hand.rotation.x = 0.15;
      return [shoulder, elbow];
    };
    const [aL, eL] = mkArm(-1, "arm-l");
    const [aR, eR] = mkArm(1, "arm-r");
    this.armL = aL;
    this.armR = aR;
    this.foreL = eL;
    this.foreR = eR;

    // Legs: hip pivot -> thigh -> knee pivot -> shin + boot (shaft/foot/toe).
    const mkLeg = (side: 1 | -1, name: string): [TransformNode, TransformNode] => {
      const hip = limb(scene, `${name}-thigh`, this.hips, new Vector3(side * 0.105, -0.02, 0), 0.082, 0.46, pants);
      const knee = new TransformNode(`${name}-knee`, scene);
      knee.parent = hip;
      knee.position.y = -0.44;
      const shin = MeshBuilder.CreateCapsule(`${name}-shin`, { radius: 0.063, height: 0.40, tessellation: 10 }, scene);
      shin.material = pants;
      shin.parent = knee;
      shin.position.y = -0.19;
      const bootShaft = MeshBuilder.CreateCylinder(
        `${name}-boot-shaft`,
        { diameterTop: 0.125, diameterBottom: 0.14, height: 0.13, tessellation: 12 },
        scene,
      );
      bootShaft.material = boots;
      bootShaft.parent = knee;
      bootShaft.position.y = -0.38;
      const foot = MeshBuilder.CreateBox(`${name}-boot-foot`, { width: 0.095, height: 0.07, depth: 0.25 }, scene);
      foot.material = boots;
      foot.parent = knee;
      foot.position = new Vector3(0, -0.455, -0.045);
      const toe = MeshBuilder.CreateSphere(`${name}-boot-toe`, { diameter: 0.09, segments: 12 }, scene);
      toe.material = boots;
      toe.parent = knee;
      toe.position = new Vector3(0, -0.462, -0.16);
      toe.scaling = new Vector3(1.0, 0.55, 1.1);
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
    // B8 Vector3.copyFrom reads private _x/_y/_z, so a plain {x,y,z}
    // object would poison every field to undefined (diag46). Copy via the
    // public accessors and refuse non-finite placements outright.
    const px = pos.x;
    const py = pos.y;
    const pz = pos.z;
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) {
      return;
    }
    this.position.copyFromFloats(px, py, pz);
    if (yaw !== undefined) {
      this.yaw = yaw;
    }
    this.velX = 0;
    this.velZ = 0;
    this.velY = 0;
    this.root.position.copyFromFloats(px, py, pz);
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
      if (!this.grounded && this.velY < -0.5) {
        // Touchdown: brief landing dip, scaled by impact speed.
        this.landTimer = 0.22;
        this.landStrength = clamp(-this.velY / 13, 0.25, 1);
      }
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
    const strideLen = 0.85 + runFactor * 1.15;
    this.phase += (dt * Math.PI * this.speedSmooth) / strideLen * (airborne ? 0.25 : 1);
    const ph = this.phase;
    const swing = Math.sin(ph);
    const swingOpp = Math.sin(ph + Math.PI);

    const legAmp = airborne ? 0.2 : 0.32 + runFactor * 0.38;
    const armAmp = airborne ? 0.25 : 0.24 + runFactor * 0.42;

    if (airborne) {
      // Rise: jump tuck. Fall: limbs trail, arms spread for balance.
      const falling = clamp((-this.velY - 1) / 6, 0, 1);
      const lerp = (a: number, b: number) => a + (b - a) * falling;
      this.legL.rotation.x = lerp(0.55, -0.2);
      this.legR.rotation.x = lerp(-0.25, 0.3);
      this.shinL.rotation.x = lerp(-0.95, -0.25);
      this.shinR.rotation.x = lerp(-0.35, -0.55);
      this.armL.rotation.x = lerp(-0.7, -0.35);
      this.armR.rotation.x = lerp(0.5, 0.35);
      this.armL.rotation.z = lerp(0.35, 0.95);
      this.armR.rotation.z = lerp(-0.35, -0.95);
      this.foreL.rotation.x = lerp(-0.5, -0.25);
      this.foreR.rotation.x = lerp(-0.4, -0.25);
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
    let landDip = 0;
    if (this.landTimer > 0) {
      this.landTimer = Math.max(0, this.landTimer - dt);
      const k = this.landTimer / 0.22;
      landDip = Math.sin((1 - k) * Math.PI) * 0.09 * this.landStrength;
    }
    this.hips.position.y = 0.95 + bob - landDip + (inWater ? Math.sin(this.time * 2.2) * 0.03 : 0);
    this.hips.rotation.x =
      clamp(moveFactor * 0.1 + runFactor * 0.12, 0, 0.26) * (airborne ? 0.4 : 1) + landDip * 1.4;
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
