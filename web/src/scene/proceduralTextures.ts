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
import { clamp01, fbm, lerp, mulberry32, smoothstep, valueNoise } from "../util/noise";

export interface ProceduralTextures {
  groundDetail: DynamicTexture;
  forestFloor: DynamicTexture;
  forestFloorBump: DynamicTexture;
  sandFloor: DynamicTexture;
  snowFloor: DynamicTexture;
  fernFrond: DynamicTexture;
  flowerSprig: DynamicTexture;
  palmFrond: DynamicTexture;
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
    const base = 196 + v * 52;
    const grain = (fine - 0.5) * 30;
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

  // Leaf mottle: desaturated green noise (vertex colour supplies hue) with
  // dark shadow pockets and bright tips so canopies read as clustered
  // foliage masses instead of smooth blobs.
  const leaf = noiseCanvas(256, 9101, 4, 6, (v, fine) => {
    let m = 178 + v * 66 + (fine - 0.5) * 30;
    if (fine > 0.74) m *= 0.8;
    else if (fine < 0.24) m *= 1.06;
    return [m * 0.8, m, m * 0.7, 255];
  });

  // Grass blades: alpha strokes, painted with a seeded RNG.
  const grassBin = makeCanvas(128, 256);
  {
    const [, ctx] = grassBin;
    const rand = mulberry32(4242);
    ctx.clearRect(0, 0, 128, 256);
    for (let blade = 0; blade < 115; blade++) {
      const x0 = rand() * 128;
      const height = 100 + rand() * 150;
      const lean = (rand() - 0.5) * 34;
      const width = 1.6 + rand() * 1.2;
      const hue = 82 + rand() * 38;
      const light = 40 + rand() * 20;
      const straw = rand() < 0.14;
      ctx.fillStyle = straw ? "hsl(42 42% 52%)" : `hsl(${hue} 44% ${light}%)`;
      ctx.beginPath();
      ctx.moveTo(x0 - width / 2, 256);
      ctx.quadraticCurveTo(x0 + lean * 0.25, 256 - height * 0.6, x0 + lean, 256 - height);
      ctx.quadraticCurveTo(x0 - lean * 0.15, 256 - height * 0.55, x0 + width / 2, 256);
      ctx.closePath();
      ctx.fill();
      if (rand() < 0.08) {
        // Seed head at the tip.
        ctx.fillStyle = "hsl(48 42% 66%)";
        ctx.beginPath();
        ctx.ellipse(x0 + lean, 256 - height - 3, 3.4, 6 + rand() * 4, lean * 0.01, 0, Math.PI * 2);
        ctx.fill();
      }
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

  // Forest floor albedo (1024): soil / leaf-litter / moss mosaic from noise,
  // then thousands of wrap-drawn leaf flecks, twigs and pebbles so the
  // texture stays tileable at the ~14 m repeat used by the ground patch.
  const forestBin = makeCanvas(1024, 1024);
  {
    const [, ctx] = forestBin;
    const image = ctx.createImageData(1024, 1024);
    const mix3 = (
      a: [number, number, number],
      b: [number, number, number],
      t: number,
    ): [number, number, number] => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
    for (let y = 0; y < 1024; y++) {
      for (let x = 0; x < 1024; x++) {
        const v1 = fbm(x / 1024, y / 1024, 8101, 5, 6, 6);
        const v2 = fbm(x / 1024, y / 1024, 8102, 4, 14, 14);
        const fine = valueNoise((x / 1024) * 48, (y / 1024) * 48, 8103, 48);
        // Bright albedo range: this texture MULTIPLIES the terrain vertex
        // colours, so mid-dark paint rendered the ground near-black.
        let c = mix3([122, 116, 92], [208, 186, 136], v1); // soil -> litter
        c = mix3(c, [138, 168, 118], smoothstep(0.5, 0.7, v2) * 0.38); // faint moss
        c = mix3(c, [226, 202, 150], smoothstep(0.62, 0.82, v1) * (1 - smoothstep(0.55, 0.75, v2)) * 0.35);
        const g = (fine - 0.5) * 30;
        const i = (y * 1024 + x) * 4;
        image.data[i] = clamp01((c[0] + g) / 255) * 255;
        image.data[i + 1] = clamp01((c[1] + g) / 255) * 255;
        image.data[i + 2] = clamp01((c[2] + g) / 255) * 255;
        image.data[i + 3] = 255;
      }
    }
    ctx.putImageData(image, 0, 0);
    const rand = mulberry32(424242);
    const wrapDraw = (x: number, y: number, fn: (dx: number, dy: number) => void): void => {
      fn(x, y);
      if (x < 28) fn(x + 1024, y);
      if (x > 996) fn(x - 1024, y);
      if (y < 28) fn(x, y + 1024);
      if (y > 996) fn(x, y - 1024);
    };
    const leafPalette = ["#a98a5c", "#97805a", "#b09668", "#86955c", "#7a8a58", "#bfa878", "#6d8348"];
    for (let n = 0; n < 1500; n++) {
      const x = rand() * 1024;
      const y = rand() * 1024;
      const ang = rand() * Math.PI;
      const len = 4 + rand() * 7;
      const wid = 1.6 + rand() * 2.6;
      ctx.fillStyle = leafPalette[Math.floor(rand() * leafPalette.length)] as string;
      ctx.globalAlpha = 0.32 + rand() * 0.3;
      wrapDraw(x, y, (dx, dy) => {
        ctx.beginPath();
        ctx.ellipse(dx, dy, len, wid, ang, 0, Math.PI * 2);
        ctx.fill();
      });
    }
    ctx.globalAlpha = 0.55;
    for (let n = 0; n < 80; n++) {
      const x = rand() * 1024;
      const y = rand() * 1024;
      const ang = rand() * Math.PI * 2;
      const len = 8 + rand() * 14;
      ctx.strokeStyle = rand() < 0.5 ? "#7a5c3e" : "#8a6c4c";
      ctx.lineWidth = 1 + rand() * 1.4;
      wrapDraw(x, y, (dx, dy) => {
        ctx.beginPath();
        ctx.moveTo(dx, dy);
        ctx.lineTo(dx + Math.cos(ang) * len, dy + Math.sin(ang) * len);
        ctx.stroke();
      });
    }
    for (let n = 0; n < 800; n++) {
      const x = rand() * 1024;
      const y = rand() * 1024;
      const r = 1.5 + rand() * 3.5;
      const shade = 158 + Math.floor(rand() * 72);
      ctx.fillStyle = `rgb(${shade},${shade - 6},${shade - 16})`;
      ctx.globalAlpha = 0.65 + rand() * 0.3;
      wrapDraw(x, y, (dx, dy) => {
        ctx.beginPath();
        ctx.ellipse(dx, dy, r, r * 0.7, rand() * Math.PI, 0, Math.PI * 2);
        ctx.fill();
      });
    }
    ctx.globalAlpha = 1;
  }

  // Forest-floor bump/roughness: grey noise field with pebble relief.
  const forestBump = noiseCanvas(512, 8104, 5, 8, (v, fine) => {
    const m = 138 + v * 86 + (fine - 0.5) * 52;
    return [m, m, m, 255];
  });

  // Fern fronds: alpha-painted arching fronds with paired leaflets.
  const fernBin = makeCanvas(256, 256);
  {
    const [, ctx] = fernBin;
    const rand = mulberry32(5151);
    ctx.clearRect(0, 0, 256, 256);
    const frond = (angDeg: number, len: number, bend: number, hue: number): void => {
      const a = (angDeg * Math.PI) / 180;
      const bx = 128;
      const by = 254;
      const steps = 20;
      ctx.strokeStyle = `hsl(${hue} 40% 26%)`;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(bx, by);
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        const px = bx + Math.sin(a) * len * t + Math.sin(t * Math.PI) * bend * Math.sin(a + Math.PI / 2);
        const py = by - Math.cos(a) * len * t + Math.sin(t * Math.PI) * bend * 0.35;
        ctx.lineTo(px, py);
      }
      ctx.stroke();
      for (let i = 2; i <= steps; i++) {
        const t = i / steps;
        const px = bx + Math.sin(a) * len * t + Math.sin(t * Math.PI) * bend * Math.sin(a + Math.PI / 2);
        const py = by - Math.cos(a) * len * t + Math.sin(t * Math.PI) * bend * 0.35;
        const ll = (1 - t) * len * 0.30 + 5;
        const light = 48 + rand() * 20;
        ctx.strokeStyle = `hsl(${hue + rand() * 16 - 8} 46% ${light}%)`;
        ctx.lineWidth = Math.max(1, 2.4 * (1 - t * 0.6));
        for (const s of [-1, 1]) {
          const la = a + s * ((62 * Math.PI) / 180);
          ctx.beginPath();
          ctx.moveTo(px, py);
          ctx.lineTo(px + Math.sin(la) * ll, py - Math.cos(la) * ll * 0.8 + ll * 0.22);
          ctx.stroke();
        }
      }
    };
    for (let f = 0; f < 9; f++) {
      const ang = -78 + f * 19.5 + (rand() - 0.5) * 8;
      frond(ang, 118 + rand() * 84, 10 + rand() * 16, 96 + rand() * 26);
    }
    const img = ctx.getImageData(0, 0, 256, 256);
    for (let px = 0; px < img.data.length; px += 4) {
      if (img.data[px + 3] === 0) {
        img.data[px] = 74;
        img.data[px + 1] = 112;
        img.data[px + 2] = 54;
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  // Flower sprigs: thin stems, small leaves, daisy/buttercup heads.
  const flowerBin = makeCanvas(128, 256);
  {
    const [, ctx] = flowerBin;
    const rand = mulberry32(6161);
    ctx.clearRect(0, 0, 128, 256);
    const head = (x: number, y: number, r: number, petal: string, centre: string): void => {
      ctx.fillStyle = petal;
      for (let p = 0; p < 6; p++) {
        const a = (p / 6) * Math.PI * 2 + rand() * 0.3;
        ctx.beginPath();
        ctx.ellipse(x + Math.cos(a) * r * 0.72, y + Math.sin(a) * r * 0.72, r * 0.52, r * 0.34, a, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = centre;
      ctx.beginPath();
      ctx.arc(x, y, r * 0.42, 0, Math.PI * 2);
      ctx.fill();
    };
    for (let sLine = 0; sLine < 7; sLine++) {
      const x0 = 14 + rand() * 100;
      const topY = 60 + rand() * 110;
      const lean = (rand() - 0.5) * 22;
      ctx.strokeStyle = "hsl(105 38% 30%)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x0, 256);
      ctx.quadraticCurveTo(x0 + lean * 0.3, (256 + topY) / 2, x0 + lean, topY);
      ctx.stroke();
      ctx.fillStyle = "hsl(105 42% 34%)";
      for (let lf = 0; lf < 2; lf++) {
        const t = 0.35 + rand() * 0.4;
        const lx = x0 + lean * t;
        const ly = 256 - (256 - topY) * t;
        ctx.beginPath();
        ctx.ellipse(lx + (rand() < 0.5 ? -7 : 7), ly, 8, 3.4, (rand() - 0.5) * 1.2, 0, Math.PI * 2);
        ctx.fill();
      }
      const kind = rand();
      if (kind < 0.45) head(x0 + lean, topY, 9 + rand() * 4, "#f2ede0", "#e8a91c");
      else if (kind < 0.75) head(x0 + lean, topY, 7 + rand() * 3, "#f4c81e", "#c77f0e");
      else head(x0 + lean, topY, 8 + rand() * 3, "#b48be0", "#e8d44d");
    }
    const img = ctx.getImageData(0, 0, 128, 256);
    for (let px = 0; px < img.data.length; px += 4) {
      if (img.data[px + 3] === 0) {
        img.data[px] = 86;
        img.data[px + 1] = 122;
        img.data[px + 2] = 62;
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  // Palm frond: one long arching rib with drooping leaflets (alpha card).
  const palmBin = makeCanvas(256, 256);
  {
    const [, ctx] = palmBin;
    const rand = mulberry32(7171);
    ctx.clearRect(0, 0, 256, 256);
    const rib = (t: number): [number, number] => {
      // Quadratic from (14,242) via (120,128) to (242,44).
      const u = 1 - t;
      return [
        u * u * 14 + 2 * u * t * 120 + t * t * 242,
        u * u * 242 + 2 * u * t * 128 + t * t * 44,
      ];
    };
    ctx.strokeStyle = "hsl(86 36% 30%)";
    ctx.lineWidth = 4;
    ctx.beginPath();
    for (let i = 0; i <= 24; i++) {
      const [px, py] = rib(i / 24);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();
    for (let i = 2; i <= 26; i++) {
      const t = i / 27;
      const [px, py] = rib(t);
      const ll = 44 + (1 - t) * 74;
      const light = 24 + rand() * 15;
      ctx.strokeStyle = `hsl(${92 + rand() * 30} 46% ${light}%)`;
      ctx.lineWidth = Math.max(1.2, 3 * (1 - t * 0.5));
      for (const s of [-1, 1]) {
        const droop = 14 + rand() * 10;
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(px + s * ll * 0.82, py - ll * 0.34 + droop);
        ctx.stroke();
      }
    }
    const img = ctx.getImageData(0, 0, 256, 256);
    for (let px = 0; px < img.data.length; px += 4) {
      if (img.data[px + 3] === 0) {
        img.data[px] = 72;
        img.data[px + 1] = 116;
        img.data[px + 2] = 56;
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  // Sand micro-detail: warm neutral speckle + faint wind ripples, drawn
  // with wrap copies so the tile is seamless at any repeat.
  const sandBin = makeCanvas(512, 512);
  {
    const ctx = sandBin[1];
    const rand = mulberry32(5150);
    ctx.fillStyle = "#c9b18a";
    ctx.fillRect(0, 0, 512, 512);
    const blotch = (x: number, y: number, r: number, style: string, alpha: number) => {
      ctx.globalAlpha = alpha;
      ctx.fillStyle = style;
      for (const ox of [-512, 0, 512]) {
        for (const oy of [-512, 0, 512]) {
          ctx.beginPath();
          ctx.ellipse(x + ox, y + oy, r, r * 0.55, rand() * 3, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    };
    for (let i = 0; i < 260; i++) {
      blotch(rand() * 512, rand() * 512, 8 + rand() * 46, rand() < 0.5 ? "#b89c72" : "#d8c49c", 0.16 + rand() * 0.2);
    }
    ctx.globalAlpha = 0.1;
    ctx.strokeStyle = "#a98c62";
    ctx.lineWidth = 2;
    for (let i = 0; i < 90; i++) {
      const y = rand() * 512;
      const x = rand() * 512;
      const r = 12 + rand() * 30;
      const a0 = rand() * 3;
      for (const ox of [-512, 0, 512]) {
        for (const oy of [-512, 0, 512]) {
          ctx.beginPath();
          ctx.arc(x + ox, y + oy, r, a0, a0 + 1.6);
          ctx.stroke();
        }
      }
    }
    for (let i = 0; i < 9000; i++) {
      ctx.globalAlpha = 0.12 + rand() * 0.3;
      ctx.fillStyle = rand() < 0.5 ? "#8f7350" : "#e8d7b4";
      ctx.fillRect(rand() * 512, rand() * 512, 1.4, 1.4);
    }
    ctx.globalAlpha = 1;
  }

  // Snow micro-detail: near-white with faint blue-grey drift shading.
  const snowBin = makeCanvas(512, 512);
  {
    const ctx = snowBin[1];
    const rand = mulberry32(6160);
    ctx.fillStyle = "#eef1f4";
    ctx.fillRect(0, 0, 512, 512);
    for (let i = 0; i < 220; i++) {
      const x = rand() * 512;
      const y = rand() * 512;
      const r = 10 + rand() * 50;
      ctx.globalAlpha = 0.08 + rand() * 0.14;
      ctx.fillStyle = rand() < 0.5 ? "#d7dee8" : "#ffffff";
      for (const ox of [-512, 0, 512]) {
        for (const oy of [-512, 0, 512]) {
          ctx.beginPath();
          ctx.ellipse(x + ox, y + oy, r, r * 0.6, rand() * 3, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
    for (let i = 0; i < 2600; i++) {
      ctx.globalAlpha = 0.25 + rand() * 0.5;
      ctx.fillStyle = rand() < 0.3 ? "#b9c6d4" : "#ffffff";
      ctx.fillRect(rand() * 512, rand() * 512, 1.3, 1.3);
    }
    ctx.globalAlpha = 1;
  }

  return {
    groundDetail: toTexture(scene, "earth-ground-detail", ground),
    forestFloor: toTexture(scene, "earth-forest-floor", forestBin[0]),
    forestFloorBump: toTexture(scene, "earth-forest-floor-bump", forestBump),
    sandFloor: toTexture(scene, "earth-sand-floor", sandBin[0]),
    snowFloor: toTexture(scene, "earth-snow-floor", snowBin[0]),
    fernFrond: toTexture(scene, "earth-fern", fernBin[0], false, true),
    flowerSprig: toTexture(scene, "earth-flower", flowerBin[0], false, true),
    palmFrond: toTexture(scene, "earth-palm-frond", palmBin[0], false, true),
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
