// EARTH (web) - deterministic procedural noise utilities.
//
// Everything here is a pure function of its integer lattice coordinates, so
// procedural detail is stable across rebuilds, devices and sessions: the same
// lat/lon always yields the same hill, tree-free clearing or texture grain.
// No Math.random anywhere near world generation (seeded RNGs only, passed in).

/** Integer lattice hash -> [0, 1). Bit-mixing (Wang-style) via imul. */
export function hash2(ix: number, iy: number, seed: number): number {
  let h = Math.imul(ix | 0, 0x27d4eb2d) ^ Math.imul(iy | 0, 0x165667b1) ^ Math.imul(seed | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Smoothstep value noise at continuous (x, y); optional lattice period wrap on x. */
export function valueNoise(
  x: number,
  y: number,
  seed: number,
  periodX = 0,
): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const wrap = (v: number): number => (periodX > 0 ? ((v % periodX) + periodX) % periodX : v);
  const x0 = wrap(ix);
  const x1 = wrap(ix + 1);
  const a = hash2(x0, iy, seed);
  const b = hash2(x1, iy, seed);
  const c = hash2(x0, iy + 1, seed);
  const d = hash2(x1, iy + 1, seed);
  const ab = a + (b - a) * sx;
  const cd = c + (d - c) * sx;
  return ab + (cd - ab) * sy;
}

/** Fractal Brownian motion in [0, 1]; `baseFreq` is cells per axis unit at octave 0. */
export function fbm(
  x: number,
  y: number,
  seed: number,
  octaves: number,
  baseFreq: number,
  periodX = 0,
  lacunarity = 2,
  gain = 0.5,
): number {
  let amp = 1;
  let freq = baseFreq;
  let sum = 0;
  let norm = 0;
  let period = periodX;
  for (let o = 0; o < octaves; o++) {
    const s = seed + o * 1013;
    sum += amp * valueNoise(x * freq, y * freq, s, period);
    norm += amp;
    amp *= gain;
    freq *= lacunarity;
    if (period > 0) {
      period *= lacunarity;
    }
  }
  return sum / norm;
}

/** Ridged fbm in [0, 1] (sharp crests) — mountain silhouettes. */
export function ridgedFbm(
  x: number,
  y: number,
  seed: number,
  octaves: number,
  baseFreq: number,
  periodX = 0,
): number {
  let amp = 1;
  let freq = baseFreq;
  let sum = 0;
  let norm = 0;
  let period = periodX;
  for (let o = 0; o < octaves; o++) {
    const n = valueNoise(x * freq, y * freq, seed + o * 7919, period);
    const ridge = 1 - Math.abs(2 * n - 1);
    sum += amp * ridge * ridge;
    norm += amp;
    amp *= 0.5;
    freq *= 2.1;
    if (period > 0) {
      period = Math.round(period * 2.1);
    }
  }
  return sum / norm;
}

/** mulberry32 seeded RNG (deterministic streams for textures/placement). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Smoothstep between edges (either order). */
export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

export function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}
