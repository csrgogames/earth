// EARTH (web) - runtime procedural textures.
//
// The user asked for rich, non-low-poly-looking surfaces without depending on
// external asset packs (which also carry licence and offline problems for an
// installable APK). Every texture here is synthesised at startup from seeded
// value noise on a canvas: tileable (lattice-period wrapped), deterministic,
// and generated locally so the app works fully offline. These are surface
// DETAIL textures only — they carry no geographic information and are never
// used as elevation or land-cover data (see terrainSampler.ts for provenance).

import { DynamicTexture, Scene, Texture } from "@babylonjs/core";
import { fbm, mulberry32, valueNoise } from "../util/noise";

export interface ProceduralTextures {
  groundDetail: DynamicTexture;
  rockDetail: DynamicTexture;
  barkDetail: DynamicTexture;
  leafDetail: DynamicTexture;
  grassBlades: DynamicTexture;
  cloudPuff: DynamicTexture;
  waterRipple: DynamicTexture;
  sunGlow: DynamicTexture;
  moonDisc: DynamicTexture;
}

function makeCanvas(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("2D canvas context unavailable");
  }
  return [canvas, ctx];
}

function toTexture(
  scene: Scene,
  name: string,
  canvas: HTMLCanvasElement,
  wrap = true,
  hasAlpha = false,
): DynamicTexture {
  const tex = new DynamicTexture(name, canvas, scene, true);
  // Babylon 8 only samples the alpha channel (alphaCutOff / blending) when
  // the texture opts in via hasAlpha — canvas textures default to opaque.
  if (hasAlpha) {
    tex.hasAlpha = true;
  }
  if (wrap) {
    tex.wrapU = Texture.WRAP_ADDRESSMODE;
    tex.wrapV = Texture.WRAP_ADDRESSMODE;
  }
  tex.update();
  return tex;
}

/** Generic tileable noise field painted through a 0..1 -> RGBA mapping. */
function noiseCanvas(
  size: number,
  seed: number,
  octaves: number,
  baseFreq: number,
  paint: (v: number, fine: number) => [number, number, number, number],
): HTMLCanvasElement {
  const [canvas, ctx] = makeCanvas(size, size);
  const image = ctx.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const v = fbm(x / size, y / size, seed, octaves, baseFreq, baseFreq);
      const fine = valueNoise(x / size * baseFreq * 8, y / size * baseFreq * 8, seed + 77, baseFreq * 8);
      const [r, g, b, a] = paint(v, fine);
      const i = (y * size + x) * 4;
      image.data[i] = r;
      image.data[i + 1] = g;
      image.data[i + 2] = b;
      image.data[i + 3] = a;
    }
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

export function createProceduralTextures(scene: Scene): ProceduralTextures {
  // Ground micro-detail: near-white grain with warm/cool speckle so it
  // multiplies vertex colours without tinting them much. Used as diffuse
  // (repeated ~every 6 m) and as bump.
  const ground = noiseCanvas(512, 3101, 5, 8, (v, fine) => {
    const base = 218 + v * 32;
    const grain = (fine - 0.5) * 20;
    const warm = (v - 0.5) * 10;
    return [
      Math.min(255, base + grain + warm),
      Math.min(255, base + grain),
      Math.min(255, base + grain - warm),
      255,
    ];
  });

  // Rock: ridged, craggy mid-grey with brown patches.
  const rockBin = makeCanvas(256, 256);
  {
    const [canvas, ctx] = rockBin;
    const image = ctx.createImageData(256, 256);
    for (let y = 0; y < 256; y++) {
      for (let x = 0; x < 256; x++) {
        const n = valueNoise(x / 16, y / 16, 5150, 16);
        const ridge = 1 - Math.abs(2 * n - 1);
        const fine = valueNoise(x / 8, y / 8, 5151, 32);
        const shade = 138 + ridge * 72 + (fine - 0.5) * 34;
        const i = (y * 256 + x) * 4;
        image.data[i] = shade + 14;
        image.data[i + 1] = shade + 4;
        image.data[i + 2] = shade - 8;
        image.data[i + 3] = 255;
      }
    }
    ctx.putImageData(image, 0, 0);
    void canvas;
  }

  // Bark: vertical streaks.
  const barkBin = makeCanvas(256, 256);
  {
    const [, ctx] = barkBin;
    const image = ctx.createImageData(256, 256);
    for (let y = 0; y < 256; y++) {
      for (let x = 0; x < 256; x++) {
        const streak = fbm(x / 256, y / 256, 7101, 3, 10, 10);
        const groove = valueNoise(x / 256 * 22, y / 256 * 3, 7102, 22);
        const shade = 86 + streak * 70 - groove * 38;
        const i = (y * 256 + x) * 4;
        image.data[i] = shade + 18;
        image.data[i + 1] = shade + 6;
        image.data[i + 2] = shade - 12;
        image.data[i + 3] = 255;
      }
    }
    ctx.putImageData(image, 0, 0);
  }

  // Leaf mottle: light desaturated green noise (vertex colour supplies hue).
  const leaf = noiseCanvas(256, 9101, 4, 6, (v, fine) => {
    const m = 192 + v * 55 + (fine - 0.5) * 30;
    return [m * 0.82, m, m * 0.74, 255];
  });

  // Grass blades: alpha strokes, painted with a seeded RNG.
  const grassBin = makeCanvas(128, 256);
  {
    const [, ctx] = grassBin;
    const rand = mulberry32(4242);
    ctx.clearRect(0, 0, 128, 256);
    for (let blade = 0; blade < 150; blade++) {
      const x0 = rand() * 128;
      const height = 110 + rand() * 140;
      const lean = (rand() - 0.5) * 30;
      const width = 2.2 + rand() * 1.6;
      const hue = 82 + rand() * 38;
      const light = 46 + rand() * 30;
      ctx.fillStyle = `hsl(${hue} 48% ${light}%)`;
      ctx.beginPath();
      ctx.moveTo(x0 - width / 2, 256);
      ctx.quadraticCurveTo(x0 + lean * 0.25, 256 - height * 0.6, x0 + lean, 256 - height);
      ctx.quadraticCurveTo(x0 - lean * 0.15, 256 - height * 0.55, x0 + width / 2, 256);
      ctx.closePath();
      ctx.fill();
    }
    // Bleed-safe background: transparent pixels get an average blade RGB so
    // mip bleeding at distance blends green-into-green instead of black.
    // Alpha stays 0, so alphaCutOff still discards them up close.
    const img = ctx.getImageData(0, 0, 128, 256);
    for (let px = 0; px < img.data.length; px += 4) {
      if (img.data[px + 3] === 0) {
        img.data[px] = 96;
        img.data[px + 1] = 138;
        img.data[px + 2] = 66;
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  // Cloud puff: soft clustered blobs, alpha falloff to the edges.
  const cloudBin = makeCanvas(256, 128);
  {
    const [, ctx] = cloudBin;
    const rand = mulberry32(777);
    ctx.clearRect(0, 0, 256, 128);
    // NOTE: canvas textures upload premultiplied; the shader multiplies
    // RGB by alpha again, so puff centres must saturate alpha to ~1 or the
    // clouds render dark slate (baseline audit D1). Build alpha up with
    // many stronger puffs; the falloff rim reads as soft cloud shading.
    for (let puff = 0; puff < 150; puff++) {
      const cx = 30 + rand() * 196;
      const cy = 44 + rand() * 44;
      const r = 12 + rand() * 30;
      const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
      const alpha = 0.30 + rand() * 0.32;
      grad.addColorStop(0, `rgba(255,255,255,${alpha})`);
      grad.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
    }
    // Cool shaded underside puffs for a little fake volume.
    for (let puff = 0; puff < 50; puff++) {
      const cx = 36 + rand() * 184;
      const cy = 72 + rand() * 34;
      const r = 14 + rand() * 26;
      const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
      const alpha = 0.18 + rand() * 0.22;
      grad.addColorStop(0, `rgba(198,210,228,${alpha})`);
      grad.addColorStop(1, "rgba(198,210,228,0)");
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
    }
    // Fade the short edges so billboards don't show a hard rectangle.
    const side = ctx.createLinearGradient(0, 0, 256, 0);
    side.addColorStop(0, "rgba(0,0,0,1)");
    side.addColorStop(0.18, "rgba(0,0,0,0)");
    side.addColorStop(0.82, "rgba(0,0,0,0)");
    side.addColorStop(1, "rgba(0,0,0,1)");
    ctx.globalCompositeOperation = "destination-out";
    ctx.fillStyle = side;
    ctx.fillRect(0, 0, 256, 128);
    ctx.globalCompositeOperation = "source-over";
  }

  // Water ripple: gentle wavy bands for diffuse+bump, scrolled over time.
  const water = noiseCanvas(256, 6201, 4, 6, (v, fine) => {
    const m = 185 + v * 45 + (fine - 0.5) * 30;
    return [m * 0.9, m * 0.98, Math.min(255, m * 1.06), 255];
  });

  // Sun glow sprite: hot core + halo.
  const glowBin = makeCanvas(256, 256);
  {
    const [, ctx] = glowBin;
    ctx.clearRect(0, 0, 256, 256);
    const halo = ctx.createRadialGradient(128, 128, 0, 128, 128, 128);
    halo.addColorStop(0, "rgba(255,244,214,1)");
    halo.addColorStop(0.12, "rgba(255,226,160,0.85)");
    halo.addColorStop(0.35, "rgba(255,190,90,0.28)");
    halo.addColorStop(1, "rgba(255,170,60,0)");
    ctx.fillStyle = halo;
    ctx.fillRect(0, 0, 256, 256);
    const core = ctx.createRadialGradient(128, 128, 0, 128, 128, 26);
    core.addColorStop(0, "rgba(255,255,248,1)");
    core.addColorStop(1, "rgba(255,240,190,0)");
    ctx.fillStyle = core;
    ctx.beginPath();
    ctx.arc(128, 128, 26, 0, Math.PI * 2);
    ctx.fill();
  }

  // Moon disc: pale disc, darker maria speckle, soft rim.
  const moonBin = makeCanvas(256, 256);
  {
    const [, ctx] = moonBin;
    const rand = mulberry32(1357);
    ctx.clearRect(0, 0, 256, 256);
    const disc = ctx.createRadialGradient(108, 104, 10, 128, 128, 92);
    disc.addColorStop(0, "#f4f6f2");
    disc.addColorStop(0.75, "#d8dcd4");
    disc.addColorStop(0.95, "#aab0a2");
    disc.addColorStop(1, "rgba(170,176,162,0)");
    ctx.fillStyle = disc;
    ctx.beginPath();
    ctx.arc(128, 128, 92, 0, Math.PI * 2);
    ctx.fill();
    ctx.save();
    ctx.beginPath();
    ctx.arc(128, 128, 88, 0, Math.PI * 2);
    ctx.clip();
    for (let i = 0; i < 46; i++) {
      const a = rand() * Math.PI * 2;
      const d = Math.sqrt(rand()) * 78;
      const cx = 128 + Math.cos(a) * d;
      const cy = 128 + Math.sin(a) * d;
      const r = 3 + rand() * 15;
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
      g.addColorStop(0, "rgba(120,126,116,0.35)");
      g.addColorStop(1, "rgba(120,126,116,0)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  return {
    groundDetail: toTexture(scene, "earth-ground-detail", ground),
    rockDetail: toTexture(scene, "earth-rock-detail", rockBin[0]),
    barkDetail: toTexture(scene, "earth-bark-detail", barkBin[0]),
    leafDetail: toTexture(scene, "earth-leaf-detail", leaf),
    grassBlades: toTexture(scene, "earth-grass", grassBin[0], false, true),
    cloudPuff: toTexture(scene, "earth-cloud", cloudBin[0], false, true),
    waterRipple: toTexture(scene, "earth-water", water),
    sunGlow: toTexture(scene, "earth-sun-glow", glowBin[0], false, true),
    moonDisc: toTexture(scene, "earth-moon", moonBin[0], false, true),
  };
}
