// Generate PWA/App icons (globe mark) as PNGs with no external deps.
// Draws an ocean disc with procedural landmasses (same value-noise family
// as the app) and a soft terminator shade. Run: node scripts/make-icons.mjs
import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";

function hash2(ix, iy, seed) {
  let h = Math.imul(ix | 0, 0x27d4eb2d) ^ Math.imul(iy | 0, 0x165667b1) ^ Math.imul(seed | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function noise(x, y, seed) {
  const ix = Math.floor(x), iy = Math.floor(y);
  const fx = x - ix, fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy, seed), b = hash2(ix + 1, iy, seed);
  const c = hash2(ix, iy + 1, seed), d = hash2(ix + 1, iy + 1, seed);
  return a + (b - a) * sx + ((c + (d - c) * sx) - (a + (b - a) * sx)) * sy;
}

function fbm(x, y, seed) {
  let sum = 0, amp = 1, norm = 0, f = 3;
  for (let o = 0; o < 4; o++) {
    sum += amp * noise(x * f, y * f, seed + o * 131);
    norm += amp; amp *= 0.5; f *= 2;
  }
  return sum / norm;
}

function render(size, maskable) {
  const out = new Uint8Array(size * size * 4);
  const c = size / 2;
  const r = size * (maskable ? 0.5 : 0.46);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (x - c) / r, dy = (y - c) / r;
      const d2 = dx * dx + dy * dy;
      const i = (y * size + x) * 4;
      let R, G, B, A = 255;
      if (maskable) { R = 6; G = 18; B = 38; }
      else { R = 0; G = 0; B = 0; A = 0; }
      if (d2 <= 1) {
        // Equirect-ish sampling so land wraps plausibly.
        const u = (Math.atan2(dx, -dy) + Math.PI) / (2 * Math.PI);
        const v = Math.acos(Math.max(-1, Math.min(1, -dy))) / Math.PI;
        const land = fbm(u * 6, v * 3, 4242);
        const shade = 0.82 + 0.18 * Math.max(0, 1 - d2 * 0.8);
        if (land > 0.52) {
          const t = Math.min(1, (land - 0.52) * 4);
          R = (58 + 60 * t) * shade;
          G = (128 + 40 * t) * shade;
          B = (62 + 20 * t) * shade;
        } else {
          const deep = 1 - Math.min(1, (0.52 - land) * 2);
          R = (18 + 22 * deep) * shade;
          G = (84 + 60 * deep) * shade;
          B = (140 + 70 * deep) * shade;
        }
        A = 255;
      }
      out[i] = R; out[i + 1] = G; out[i + 2] = B; out[i + 3] = A;
    }
  }
  return out;
}

function crc32(buf) {
  let table = crc32._t;
  if (!table) {
    table = crc32._t = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) crc = table[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function png(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0; // filter: none
    Buffer.from(rgba.buffer, y * size * 4, size * 4).copy(raw, y * (size * 4 + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

mkdirSync(new URL("../public/icons", import.meta.url), { recursive: true });
for (const [name, size, maskable] of [
  ["icon-192.png", 192, false],
  ["icon-512.png", 512, false],
  ["icon-maskable-512.png", 512, true],
]) {
  const path = new URL(`../public/icons/${name}`, import.meta.url);
  writeFileSync(path, png(size, render(size, maskable)));
  console.log("wrote", name, size);
}
