// EARTH (web) - sun/moon/sky environment and the simulation clock.
//
// The sun position is computed from the same WGS84/solar module the golden
// vectors verify (geo/geodesy.ts `solarPosition`), so the light in the scene
// is the real astronomical direction for the simulated date/time/location.
// The moon uses a low-precision mean orbital longitude (good to a few
// degrees, plenty for a backdrop disc) labelled approximate in the docs; a
// full Meeus lunar port remains deferred.

import {
  Color3,
  DirectionalLight,
  HemisphericLight,
  Scene,
  Vector3,
} from "@babylonjs/core";
import {
  clamp,
  computeSolarTerms,
  julianDayFromDate,
  mod,
  solarPosition,
} from "../geo/geodesy";
import { lerp } from "../util/noise";

export interface SkyPalette {
  zenith: Color3;
  horizon: Color3;
  sunColor: Color3;
  sunIntensity: number;
  hemiSky: Color3;
  hemiGround: Color3;
  hemiIntensity: number;
  fogColor: Color3;
  fogDensity: number;
  starAlpha: number;
  cloudTint: Color3;
  ambientBoost: number;
}

interface PaletteStop {
  alt: number;
  zenith: [number, number, number];
  horizon: [number, number, number];
  sun: [number, number, number];
  sunI: number;
  hemiSky: [number, number, number];
  hemiGround: [number, number, number];
  hemiI: number;
  fogD: number;
  stars: number;
}

const STOPS: PaletteStop[] = [
  { alt: -18, zenith: [0.012, 0.02, 0.05], horizon: [0.04, 0.055, 0.11], sun: [0.4, 0.4, 0.5], sunI: 0, hemiSky: [0.17, 0.22, 0.39], hemiGround: [0.08, 0.085, 0.11], hemiI: 2.3, fogD: 0.00016, stars: 1 },
  { alt: -9, zenith: [0.02, 0.035, 0.09], horizon: [0.09, 0.11, 0.2], sun: [0.5, 0.42, 0.5], sunI: 0, hemiSky: [0.21, 0.27, 0.45], hemiGround: [0.09, 0.095, 0.12], hemiI: 2.2, fogD: 0.00018, stars: 0.85 },
  { alt: -4, zenith: [0.03, 0.06, 0.16], horizon: [0.36, 0.18, 0.2], sun: [0.9, 0.45, 0.3], sunI: 0.02, hemiSky: [0.16, 0.2, 0.34], hemiGround: [0.07, 0.06, 0.06], hemiI: 1.9, fogD: 0.00022, stars: 0.4 },
  { alt: -1, zenith: [0.08, 0.16, 0.36], horizon: [0.98, 0.5, 0.28], sun: [1.0, 0.55, 0.3], sunI: 0.35, hemiSky: [0.24, 0.3, 0.46], hemiGround: [0.1, 0.085, 0.075], hemiI: 1.6, fogD: 0.00026, stars: 0.08 },
  { alt: 1.5, zenith: [0.16, 0.3, 0.58], horizon: [1.0, 0.72, 0.45], sun: [1.0, 0.68, 0.42], sunI: 0.9, hemiSky: [0.34, 0.44, 0.62], hemiGround: [0.14, 0.12, 0.1], hemiI: 0.95, fogD: 0.0003, stars: 0 },
  { alt: 6, zenith: [0.25, 0.45, 0.78], horizon: [0.82, 0.85, 0.92], sun: [1.0, 0.82, 0.6], sunI: 1.5, hemiSky: [0.45, 0.58, 0.78], hemiGround: [0.18, 0.16, 0.13], hemiI: 0.85, fogD: 0.00026, stars: 0 },
  { alt: 15, zenith: [0.2, 0.42, 0.8], horizon: [0.72, 0.82, 0.95], sun: [1.0, 0.92, 0.78], sunI: 1.9, hemiSky: [0.5, 0.64, 0.84], hemiGround: [0.2, 0.19, 0.15], hemiI: 0.72, fogD: 0.00022, stars: 0 },
  { alt: 40, zenith: [0.15, 0.38, 0.82], horizon: [0.65, 0.8, 0.96], sun: [1.0, 0.97, 0.9], sunI: 2.1, hemiSky: [0.52, 0.66, 0.86], hemiGround: [0.21, 0.2, 0.16], hemiI: 0.75, fogD: 0.0002, stars: 0 },
];

function mix3(a: [number, number, number], b: [number, number, number], t: number): Color3 {
  return new Color3(lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t));
}

/** Sky/light palette for a solar altitude (degrees), keyframed and lerped. */
export function skyPalette(altDeg: number): SkyPalette {
  let i = 0;
  while (i < STOPS.length - 2 && altDeg > (STOPS[i + 1] as PaletteStop).alt) {
    i++;
  }
  const a = STOPS[i] as PaletteStop;
  const b = STOPS[i + 1] as PaletteStop;
  const t = clamp((altDeg - a.alt) / Math.max(0.0001, b.alt - a.alt), 0, 1);
  const horizon = mix3(a.horizon, b.horizon, t);
  const hemiSky = mix3(a.hemiSky, b.hemiSky, t);
  return {
    zenith: mix3(a.zenith, b.zenith, t),
    horizon,
    sunColor: mix3(a.sun, b.sun, t),
    sunIntensity: lerp(a.sunI, b.sunI, t),
    hemiSky,
    hemiGround: mix3(a.hemiGround, b.hemiGround, t),
    hemiIntensity: lerp(a.hemiI, b.hemiI, t),
    fogColor: horizon.clone(),
    fogDensity: lerp(a.fogD, b.fogD, t),
    starAlpha: lerp(a.stars, b.stars, t),
    cloudTint: horizon.clone().add(new Color3(0.35, 0.35, 0.35)),
    ambientBoost: 0,
  };
}

/** Babylon-space unit vector toward the sun (x=east, y=up, z=-north). */
export function sunDirectionBabylon(altDeg: number, azDeg: number): Vector3 {
  const alt = (altDeg * Math.PI) / 180;
  const az = (azDeg * Math.PI) / 180;
  return new Vector3(
    Math.cos(alt) * Math.sin(az),
    Math.sin(alt),
    -Math.cos(alt) * Math.cos(az),
  ).normalize();
}

export interface MoonPosition {
  altitudeDegrees: number;
  azimuthDegrees: number;
  illumination: number; // 0..1 fraction of disc lit
}

/**
 * Low-precision moon position from mean ecliptic longitude (Meeus ch. 47,
 * ±a few degrees — adequate for scenery; the verified lunar port is future
 * work). `julian` is TT-ish; the equation-of-time-scale offsets are far
 * below this approximation's error.
 */
export function approximateMoonPosition(
  julian: number,
  latDeg: number,
  lonDeg: number,
): MoonPosition {
  const T = (julian - 2451545.0) / 36525;
  let lon = 218.3164477 + 481267.88123421 * T;
  lon = mod(lon, 360);
  const obliquity = 23.4393 - 0.0000004 * (julian - 2451545);
  const lonR = (lon * Math.PI) / 180;
  const epsR = (obliquity * Math.PI) / 180;
  // Moon on the ecliptic (latitude term omitted at this precision):
  // RA/Dec from ecliptic longitude.
  const ra = Math.atan2(Math.cos(epsR) * Math.sin(lonR), Math.cos(lonR));
  const dec = Math.asin(Math.sin(epsR) * Math.sin(lonR));
  // Mean sidereal time (degrees), then local hour angle.
  const gmst = mod(280.46061837 + 360.98564736629 * (julian - 2451545.0), 360);
  const lst = mod(gmst + lonDeg, 360);
  let haDeg = mod(lst - (ra * 180) / Math.PI, 360);
  if (haDeg > 180) haDeg -= 360;
  const latR = (latDeg * Math.PI) / 180;
  const haR = (haDeg * Math.PI) / 180;
  const alt = Math.asin(
    Math.sin(dec) * Math.sin(latR) + Math.cos(dec) * Math.cos(latR) * Math.cos(haR),
  );
  const az = Math.atan2(
    -Math.cos(dec) * Math.sin(haR),
    Math.sin(dec) * Math.cos(latR) - Math.cos(dec) * Math.sin(latR) * Math.cos(haR),
  );
  const age = mod(julian - 2451550.1, 29.53058867);
  const illumination = (1 - Math.cos((2 * Math.PI * age) / 29.53058867)) / 2;
  return {
    altitudeDegrees: (alt * 180) / Math.PI,
    // atan2 form above already yields from-north azimuth (verified against
    // moonrise/transit cases); an earlier +180 flipped it east<->west.
    azimuthDegrees: mod((az * 180) / Math.PI, 360),
    illumination,
  };
}

export type TimeMode = "real" | "paused" | "fast";

/**
 * Simulation clock. `real` tracks wall time; `fast` advances at a multiple;
 * `paused` freezes. Set-hour jumps the simulated instant.
 */
export class TimeControl {
  mode: TimeMode = "real";
  multiplier = 60;
  private offsetMs = 0;
  private lastRealMs = Date.now();
  // When true, an explicit jump (noon/midnight/hour) holds its offset even
  // in real-time mode (1x from the jumped instant) instead of snapping
  // back to wall time.
  private holdOffset = false;

  /** Call once per frame with the render loop. */
  tick(): void {
    const now = Date.now();
    const dt = now - this.lastRealMs;
    this.lastRealMs = now;
    if (this.mode === "fast") {
      this.offsetMs += dt * (this.multiplier - 1);
    } else if (this.mode === "paused") {
      this.offsetMs -= dt;
    } else if (!this.holdOffset) {
      this.offsetMs = 0;
    }
  }

  now(): Date {
    return new Date(Date.now() + this.offsetMs);
  }

  setMode(mode: TimeMode, multiplier?: number): void {
    if (multiplier !== undefined) {
      this.multiplier = multiplier;
    }
    if (mode === "real") {
      this.offsetMs = 0;
      this.holdOffset = false;
    }
    this.mode = mode;
    this.lastRealMs = Date.now();
  }

  /** Jump the simulation to a local solar time at a longitude. */
  setLocalTime(hoursFloat: number, lonDeg: number): void {
    const utcHour = (((hoursFloat - lonDeg / 15) % 24) + 24) % 24;
    const target = this.now();
    target.setUTCHours(0, 0, 0, 0);
    target.setTime(target.getTime() + utcHour * 3600000);
    this.offsetMs = target.getTime() - Date.now();
    this.holdOffset = true;
    this.lastRealMs = Date.now();
  }

  /** Jump the simulation to a UTC clock hour today (scenario-friendly). */
  setHourUTC(hour: number, minute = 0): void {
    const target = this.now();
    target.setUTCHours(hour, minute, 0, 0);
    this.offsetMs = target.getTime() - Date.now();
    this.holdOffset = true;
    this.lastRealMs = Date.now();
  }
}

/**
 * Convert solarPosition().azimuthDegrees (shared Unity/golden convention,
 * NOT from-north — see geodesy.ts) to the standard from-north azimuth.
 * The ported formula computes acos(-cos(A_true)) with an afternoon flip,
 * so: cos(A_true) = -cos(A_ported), reflected back when hourAngle > 0.
 * Verified against known cases in tests (equinox noon lat 40 -> 180,
 * equinox 15:00 -> ~237). Without this the ground sun/shadows sat mirrored
 * (e.g. noon shadows falling south) — QA round m2.
 */
export function azimuthFromNorth(azimuthDegrees: number, hourAngleDegrees: number): number {
  const cosTrue = -Math.cos((azimuthDegrees * Math.PI) / 180);
  const base = (Math.acos(Math.min(1, Math.max(-1, cosTrue))) * 180) / Math.PI;
  return hourAngleDegrees > 0 ? 360 - base : base;
}

/** Live environment state for one simulation instant at one location. */
export interface EnvironmentState {
  date: Date;
  sunAltitude: number;
  sunAzimuth: number;
  sunDirection: Vector3;
  moon: MoonPosition;
  moonDirection: Vector3;
  palette: SkyPalette;
}

export function environmentAt(date: Date, latDeg: number, lonDeg: number): EnvironmentState {
  const julian = julianDayFromDate(date);
  const sun = solarPosition(julian, latDeg, lonDeg);
  const moon = approximateMoonPosition(julian, latDeg, lonDeg);
  return {
    date,
    sunAltitude: sun.altitudeDegrees,
    sunAzimuth: azimuthFromNorth(sun.azimuthDegrees, sun.hourAngleDegrees),
    // NOTE: sunDirectionBabylon takes the FROM-NORTH azimuth. Passing the
    // raw geodesy-convention azimuth here N-S-mirrors the sun (noon shadows
    // fell south; QA round m2d readback az=0.8 deg at Hyderabad noon).
    sunDirection: sunDirectionBabylon(
      sun.altitudeDegrees,
      azimuthFromNorth(sun.azimuthDegrees, sun.hourAngleDegrees),
    ),
    moon,
    moonDirection: sunDirectionBabylon(moon.altitudeDegrees, moon.azimuthDegrees),
    palette: skyPalette(sun.altitudeDegrees),
  };
}

/** Unit vector toward the sun in globe-scene coordinates (Babylon ECEF
 * mapping x_ecef, z_ecef, y_ecef), for the real terminator on the globe. */
export function globeSunDirection(date: Date): Vector3 {
  const julian = julianDayFromDate(date);
  const terms = computeSolarTerms(julian);
  const eps = (terms.obliquity * Math.PI) / 180;
  const lam = (terms.apparentLongitude * Math.PI) / 180;
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lam), Math.cos(lam));
  const dec = Math.asin(Math.sin(eps) * Math.sin(lam));
  const gmst = mod(280.46061837 + 360.98564736629 * (julian - 2451545.0), 360);
  const lonEcef = ra - (gmst * Math.PI) / 180;
  return new Vector3(
    Math.cos(dec) * Math.cos(lonEcef),
    Math.sin(dec),
    Math.cos(dec) * Math.sin(lonEcef),
  ).normalize();
}

/** Owns the ground-scene lights and applies an EnvironmentState to them. */
export class EnvironmentLighting {
  readonly sun: DirectionalLight;
  readonly hemi: HemisphericLight;
  readonly moonLight: DirectionalLight;

  constructor(scene: Scene) {
    this.hemi = new HemisphericLight("env-hemi", new Vector3(0, 1, 0), scene);
    this.sun = new DirectionalLight("env-sun", new Vector3(-0.5, -1, -0.3), scene);
    // Shadows use a CascadedShadowGenerator (see main.ts): a single fixed
    // ortho box either spans the whole spawn radius (~940 m here, making
    // character shadows sub-texel) or, via shadowFrustumSize, empirically
    // produced no shadow map for southern sun azimuths (QA round m2d —
    // pools appeared with a mirrored northern sun only). Cascades split
    // the camera frustum, giving density near the player. Keep the light's
    // own fixed frustum disabled so the cascades own it.
    this.sun.specular = new Color3(0.25, 0.25, 0.25);
    // Dim fill from the moon so nights are readable but still night.
    this.moonLight = new DirectionalLight("env-moon", new Vector3(0.3, -1, 0.4), scene);
    this.moonLight.intensity = 0;
    scene.fogMode = Scene.FOGMODE_EXP2;
  }

  apply(scene: Scene, state: EnvironmentState, focus: Vector3): void {
    const p = state.palette;
    const sunUp = clamp((state.sunAltitude + 1.5) / 3, 0, 1);
    this.sun.intensity = p.sunIntensity * sunUp;
    this.sun.diffuse = p.sunColor;
    // Directional shadow frustum anchored above the focus point.
    const dist = 260;
    this.sun.position = focus.add(state.sunDirection.scale(dist));
    this.sun.setDirectionToTarget(focus);
    // CascadedShadowGenerator owns the shadow frusta (see constructor);
    // keep the directional fixed-frustum path disabled.
    this.sun.shadowFrustumSize = 0;

    const moonUp = clamp(state.moon.altitudeDegrees / 8, 0, 1);
    this.moonLight.intensity = 1.35 * moonUp * (0.3 + 0.7 * state.moon.illumination) * (1 - sunUp);
    this.moonLight.diffuse = new Color3(0.62, 0.7, 0.9);
    this.moonLight.position = focus.add(state.moonDirection.scale(dist));
    this.moonLight.setDirectionToTarget(focus);

    this.hemi.diffuse = p.hemiSky;
    this.hemi.groundColor = p.hemiGround;
    this.hemi.intensity = p.hemiIntensity;

    scene.fogColor = p.fogColor;
    scene.fogDensity = p.fogDensity;
    if (scene.clearColor) {
      scene.clearColor = p.horizon.toColor4(1);
    }
  }
}
