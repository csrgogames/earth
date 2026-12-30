// EARTH (web) - ground-mode input: keyboard, pointer look, touch joystick.
//
// Desktop: WASD/arrows move (camera-relative), Shift run, Space jump, mouse
// drag orbits the camera, wheel zooms. Touch: left virtual joystick moves,
// drag on the view orbits, pinch/wheel zooms, on-screen Jump/Run/Camera
// buttons. Sensitivity and joystick opacity are adjustable and persisted.

import { clamp } from "../geo/geodesy";

export interface GroundSettings {
  sensitivity: number; // 0.4 .. 2.2 look multiplier
  joystickOpacity: number; // 0.25 .. 1
  quality: "low" | "medium" | "high";
}

const SETTINGS_KEY = "earth.groundSettings.v1";

export function defaultSettings(isCoarsePointer: boolean): GroundSettings {
  // Capability-aware tier defaults (M7): touch devices and weak
  // hardware (<=4 cores or <=3 GB reported memory) start Low; strong
  // desktops (>=8 cores, >=6 GB) start High; everything else Medium.
  // Users can override in Settings; the choice persists. deviceMemory
  // is Chromium-only — absent elsewhere, treated as plentiful.
  const nav = typeof navigator !== "undefined" ? navigator : undefined;
  const cores = nav?.hardwareConcurrency ?? 8;
  const mem = (nav as { deviceMemory?: number } | undefined)?.deviceMemory ?? 8;
  const weak = cores <= 4 || mem <= 3;
  const strong = cores >= 8 && mem >= 6;
  return {
    sensitivity: 1,
    joystickOpacity: 0.85,
    quality: isCoarsePointer || weak ? "low" : strong ? "high" : "medium",
  };
}

export function loadSettings(isCoarsePointer: boolean): GroundSettings {
  const fallback = defaultSettings(isCoarsePointer);
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) {
      return fallback;
    }
    const parsed = JSON.parse(raw) as Partial<GroundSettings>;
    return {
      sensitivity: clampNumber(parsed.sensitivity, 0.4, 2.2, fallback.sensitivity),
      joystickOpacity: clampNumber(parsed.joystickOpacity, 0.25, 1, fallback.joystickOpacity),
      quality:
        parsed.quality === "low" || parsed.quality === "medium" || parsed.quality === "high"
          ? parsed.quality
          : fallback.quality,
    };
  } catch {
    return fallback;
  }
}

function clampNumber(v: unknown, lo: number, hi: number, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;
}

export interface ControlFrame {
  /** Strafe axis: -1 left .. +1 right (camera-relative). */
  strafe: number;
  /** Forward axis: -1 back .. +1 forward (camera-relative). */
  forward: number;
  run: boolean;
  jumpPressed: boolean;
}

interface HudElements {
  joystickBase: HTMLElement;
  joystickKnob: HTMLElement;
  btnJump: HTMLElement;
  btnRun: HTMLElement;
  btnCam: HTMLElement;
}

/**
 * Aggregates all ground-mode input sources. Camera orbit state (yaw,
 * elevation, distance) lives here; the app applies it to the camera rig.
 * Yaw convention: camera sits at target + dist*(sin(yaw)*cosEl, sinEl,
 * cos(yaw)*cosEl), so yaw=0 puts the camera south of the player looking
 * north (-Z). Player forward (away from camera) = -(sin(yaw), cos(yaw)).
 */
export class GroundControls {
  settings: GroundSettings;
  yaw = 0;
  elevation = 0.32; // radians above horizontal
  distance = 7;

  private readonly keys = new Set<string>();
  private jumpQueued = false;
  private runToggle = false;
  private readonly hud: HudElements | null;
  private readonly onSettingsChanged: ((s: GroundSettings) => void) | null;
  private joyX = 0;
  private joyY = 0;
  private activePointers = new Map<number, { x: number; y: number }>();
  private pinchDist = 0;
  private enabled = false;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    hud: HudElements | null,
    options?: { onSettingsChanged?: (s: GroundSettings) => void },
  ) {
    this.hud = hud;
    this.onSettingsChanged = options?.onSettingsChanged ?? null;
    this.settings = loadSettings(
      typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches,
    );
    this.applySettingsToDom();
    this.installKeyboard();
    this.installPointerLook();
    this.installHud();
  }

  setEnabled(on: boolean): void {
    this.enabled = on;
    if (!on) {
      this.keys.clear();
      this.joyX = 0;
      this.joyY = 0;
      this.activePointers.clear();
      this.resetJoystickKnob();
    }
  }

  get isEnabled(): boolean {
    return this.enabled;
  }

  saveSettings(): void {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings));
    } catch {
      // storage unavailable (private mode): settings simply don't persist
    }
    this.applySettingsToDom();
    this.onSettingsChanged?.(this.settings);
  }

  /** Poll per frame. Horizontal axes are already camera-relative. */
  poll(): ControlFrame {
    if (!this.enabled) {
      return { strafe: 0, forward: 0, run: false, jumpPressed: false };
    }
    let strafe = this.joyX;
    let forward = -this.joyY;
    const k = this.keys;
    if (k.has("KeyW") || k.has("ArrowUp")) forward += 1;
    if (k.has("KeyS") || k.has("ArrowDown")) forward -= 1;
    if (k.has("KeyA") || k.has("ArrowLeft")) strafe -= 1;
    if (k.has("KeyD") || k.has("ArrowRight")) strafe += 1;
    const run =
      this.runToggle || k.has("ShiftLeft") || k.has("ShiftRight");
    const jumpPressed = this.jumpQueued;
    this.jumpQueued = false;
    return {
      strafe: clamp(strafe, -1, 1),
      forward: clamp(forward, -1, 1),
      run,
      jumpPressed,
    };
  }

  /** Camera-relative wish direction in world XZ for the player. */
  wishDirection(frame: ControlFrame): { x: number; z: number } {
    const sin = Math.sin(this.yaw);
    const cos = Math.cos(this.yaw);
    // forward (away from camera) = -(sin, cos); right = (cos... cross(up, fwd)?)
    // right = forward x up -> for fwd=(-s,0,-c): right = (fwd.z*0 - ... ) use:
    // right = (-cos, 0, sin)?? Check yaw=0: camera at +Z south looking -Z (north).
    // Screen right is +X (east). fwd=(0,0,-1). right should be (1,0,0) = (cos0, 0, -sin0) = (1,0,0) ✓.
    const fx = -sin;
    const fz = -cos;
    const rx = cos;
    const rz = -sin;
    let x = fx * frame.forward + rx * frame.strafe;
    let z = fz * frame.forward + rz * frame.strafe;
    const len = Math.hypot(x, z);
    if (len > 1) {
      x /= len;
      z /= len;
    }
    return { x, z };
  }

  queueJump(): void {
    this.jumpQueued = true;
  }

  // -- installation --------------------------------------------------------

  private installKeyboard(): void {
    window.addEventListener("keydown", (evt) => {
      if (!this.enabled) {
        return;
      }
      if (evt.code === "Space") {
        if (!evt.repeat) {
          this.jumpQueued = true;
        }
        evt.preventDefault();
      }
      if (evt.code.startsWith("Arrow")) {
        evt.preventDefault();
      }
      this.keys.add(evt.code);
    });
    window.addEventListener("keyup", (evt) => {
      this.keys.delete(evt.code);
    });
    window.addEventListener("blur", () => {
      this.keys.clear();
    });
  }

  private installPointerLook(): void {
    const canvas = this.canvas;
    canvas.addEventListener("pointerdown", (evt) => {
      if (!this.enabled) {
        return;
      }
      canvas.setPointerCapture(evt.pointerId);
      this.activePointers.set(evt.pointerId, { x: evt.clientX, y: evt.clientY });
      if (this.activePointers.size === 2) {
        const pts = [...this.activePointers.values()];
        const a = pts[0] as { x: number; y: number };
        const b = pts[1] as { x: number; y: number };
        this.pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
      }
    });
    canvas.addEventListener("pointermove", (evt) => {
      if (!this.enabled || !this.activePointers.has(evt.pointerId)) {
        return;
      }
      const prev = this.activePointers.get(evt.pointerId) as { x: number; y: number };
      const dx = evt.clientX - prev.x;
      const dy = evt.clientY - prev.y;
      this.activePointers.set(evt.pointerId, { x: evt.clientX, y: evt.clientY });
      if (this.activePointers.size === 1) {
        const s = 0.0052 * this.settings.sensitivity;
        this.yaw -= dx * s;
        this.elevation = clamp(this.elevation + dy * s, -0.12, 1.25);
      } else if (this.activePointers.size === 2) {
        const pts = [...this.activePointers.values()];
        const a = pts[0] as { x: number; y: number };
        const b = pts[1] as { x: number; y: number };
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (this.pinchDist > 0) {
          this.distance = clamp(this.distance * (this.pinchDist / d), 3.2, 18);
        }
        this.pinchDist = d;
      }
    });
    const release = (evt: PointerEvent): void => {
      this.activePointers.delete(evt.pointerId);
      if (this.activePointers.size < 2) {
        this.pinchDist = 0;
      }
    };
    canvas.addEventListener("pointerup", release);
    canvas.addEventListener("pointercancel", release);
    canvas.addEventListener(
      "wheel",
      (evt) => {
        if (!this.enabled) {
          return;
        }
        evt.preventDefault();
        this.distance = clamp(this.distance * Math.exp(evt.deltaY * 0.0011), 3.2, 18);
      },
      { passive: false },
    );
  }

  private installHud(): void {
    const hud = this.hud;
    if (!hud) {
      return;
    }
    const base = hud.joystickBase;
    let joyPointer: number | null = null;
    const setFromEvent = (evt: PointerEvent): void => {
      const rect = base.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      let dx = evt.clientX - cx;
      let dy = evt.clientY - cy;
      const max = rect.width * 0.34;
      const len = Math.hypot(dx, dy);
      if (len > max) {
        dx = (dx / len) * max;
        dy = (dy / len) * max;
      }
      const dead = 0.14;
      let nx = dx / max;
      let ny = dy / max;
      if (Math.hypot(nx, ny) < dead) {
        nx = 0;
        ny = 0;
      }
      this.joyX = nx;
      this.joyY = ny;
      hud.joystickKnob.style.transform = `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px))`;
    };
    base.addEventListener("pointerdown", (evt) => {
      if (!this.enabled) return;
      joyPointer = evt.pointerId;
      base.setPointerCapture(evt.pointerId);
      setFromEvent(evt);
      evt.preventDefault();
    });
    base.addEventListener("pointermove", (evt) => {
      if (evt.pointerId === joyPointer) {
        setFromEvent(evt);
      }
    });
    const endJoy = (evt: PointerEvent): void => {
      if (evt.pointerId === joyPointer) {
        joyPointer = null;
        this.joyX = 0;
        this.joyY = 0;
        this.resetJoystickKnob();
      }
    };
    base.addEventListener("pointerup", endJoy);
    base.addEventListener("pointercancel", endJoy);

    hud.btnJump.addEventListener("pointerdown", (evt) => {
      evt.preventDefault();
      if (this.enabled) {
        this.queueJump();
      }
    });
    hud.btnRun.addEventListener("click", () => {
      this.runToggle = !this.runToggle;
      hud.btnRun.classList.toggle("active", this.runToggle);
    });
    hud.btnCam.addEventListener("click", () => {
      this.distance = this.distance < 9 ? 13 : 5.5;
    });
  }

  private resetJoystickKnob(): void {
    if (this.hud) {
      this.hud.joystickKnob.style.transform = "translate(-50%, -50%)";
    }
  }

  private applySettingsToDom(): void {
    if (this.hud) {
      this.hud.joystickBase.style.opacity = String(this.settings.joystickOpacity);
    }
    const sens = document.getElementById("setSensitivity") as HTMLInputElement | null;
    const opac = document.getElementById("setOpacity") as HTMLInputElement | null;
    const qual = document.getElementById("setQuality") as HTMLSelectElement | null;
    if (sens) sens.value = String(this.settings.sensitivity);
    if (opac) opac.value = String(this.settings.joystickOpacity);
    if (qual) qual.value = this.settings.quality;
  }

  /** Wire the settings panel controls (call once after DOM exists). */
  installSettingsPanel(): void {
    const sens = document.getElementById("setSensitivity") as HTMLInputElement | null;
    const opac = document.getElementById("setOpacity") as HTMLInputElement | null;
    const qual = document.getElementById("setQuality") as HTMLSelectElement | null;
    const sensVal = document.getElementById("setSensitivityVal");
    sens?.addEventListener("input", () => {
      this.settings.sensitivity = clampNumber(parseFloat(sens.value), 0.4, 2.2, 1);
      if (sensVal) sensVal.textContent = this.settings.sensitivity.toFixed(2) + "×";
      this.saveSettings();
    });
    opac?.addEventListener("input", () => {
      this.settings.joystickOpacity = clampNumber(parseFloat(opac.value), 0.25, 1, 0.85);
      this.saveSettings();
    });
    qual?.addEventListener("change", () => {
      if (qual.value === "low" || qual.value === "medium" || qual.value === "high") {
        this.settings.quality = qual.value;
        this.saveSettings();
      }
    });
    if (sensVal) sensVal.textContent = this.settings.sensitivity.toFixed(2) + "×";
  }
}

/** Returned camera offset direction (unit) for yaw/elevation. */
export function cameraOffset(yaw: number, elevation: number): { x: number; y: number; z: number } {
  const ce = Math.cos(elevation);
  return {
    x: Math.sin(yaw) * ce,
    y: Math.sin(elevation),
    z: Math.cos(yaw) * ce,
  };
}
