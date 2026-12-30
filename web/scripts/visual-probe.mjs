// Visual QA probe (dev tool, not shipped in the app bundle): captures
// consistent before/after screenshots at fixed geographic scenes/cameras
// for the visual-quality upgrade QA rounds. Every round uses the same
// scenes so defects can be compared pixel-for-pixel across milestones.
// Usage: LD_LIBRARY_PATH=<nss-libs> node scripts/visual-probe.mjs <tag>
//        PROBE_ONLY=globe-wide,pacific node scripts/visual-probe.mjs m2
// EARTH_CHROMIUM_PATH overrides the sandbox Chromium path (default:
// Playwright's bundled Chromium). FPS printed is sandbox rAF pacing only
// and is NOT representative of GPU performance (see VISUAL_QUALITY_AUDIT).
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";

const TAG = process.argv[2] ?? "before";
const ONLY = new Set((process.env.PROBE_ONLY ?? "").split(",").map((s) => s.trim()).filter(Boolean));
const want = (n) => ONLY.size === 0 || ONLY.has(n);
const OUT = `../docs/screenshots`;
mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.EARTH_CHROMIUM_PATH || "/tmp/chromium", args: ["--no-sandbox"] });

async function fps(page) {
  return page.evaluate(() => new Promise((res) => {
    let frames = 0;
    const t0 = performance.now();
    const loop = () => {
      frames++;
      if (performance.now() - t0 < 2000) requestAnimationFrame(loop);
      else res(Math.round((frames / (performance.now() - t0)) * 1000 * 10) / 10);
    };
    requestAnimationFrame(loop);
  }));
}

async function shot(page, name) {
  if (!want(name)) return;
  const f = fps(page).catch(() => -1);
  await page.screenshot({ path: `${OUT}/${TAG}-${name}.jpg`, type: "jpeg", quality: 82 });
  console.log(`SHOT ${name} fps=${await f}`);
}

async function descend(page, lat, lon) {
  await page.evaluate(([la, lo]) => window.__earth.descendTo(la, lo), [lat, lon]);
  await page.waitForFunction(() => window.__earth?.getMode() === "ground", null, { timeout: 120000 });
  await page.waitForTimeout(2600);
}


async function clickTime(page, kind) {
  // Evaluate-click: Playwright's actionability waits time out on this
  // software-rendered sandbox (page busy at ~1 fps); DOM click is enough.
  await page.evaluate((k) => document.querySelector(`[data-time="${k}"]`)?.click(), kind);
}

const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.on("pageerror", (e) => console.log("PAGE-ERR:", String(e).slice(0, 200)));
await page.goto("http://127.0.0.1:4173/earth/");
await page.waitForFunction(() => window.__earth?.ready === true, null, { timeout: 90000 });
await page.waitForTimeout(2200);
await shot(page, "globe-wide");
await page.evaluate(() => {
  const c = window.__earth.camera;
  c.alpha = 0.9; c.beta = 1.05; c.radius = 128;
  c.setTarget(window.__earth.camera.getTarget());
});
await page.waitForTimeout(900);
await shot(page, "globe-close");

// Reset globe view, then ground scenes (local noon for day shots).
await page.evaluate(() => { const c = window.__earth.camera; c.alpha = 0; c.beta = 1.22; c.radius = 235; c.setTarget(c.position.clone().multiplyByFloats(0, 0, 0)); });
await descend(page, 17.385, 78.487);
await clickTime(page, "noon");
await page.waitForTimeout(2200);
await shot(page, "hyderabad-noon");

// Character close-up (face the camera) + run stride.
await page.evaluate(() => {
  const ctl = window.__earth.getControls();
  ctl.yaw = Math.PI; ctl.elevation = 0.1; ctl.distance = 2.7;
});
await page.waitForTimeout(900);
await shot(page, "character-closeup");
await page.evaluate(() => {
  const ctl = window.__earth.getControls();
  ctl.yaw = 0; ctl.elevation = 0.34; ctl.distance = 7.5;
});
await page.keyboard.down("KeyW");
await page.waitForTimeout(2600);
await shot(page, "character-run");
await page.keyboard.up("KeyW");

// Jump: tuck at apex, then touchdown landing dip.
await page.keyboard.press("Space");
await page.waitForTimeout(450);
await shot(page, "character-jump");
await page.waitForTimeout(1400);
await shot(page, "character-land");

// Night (local midnight jump).
await clickTime(page, "midnight");
await page.waitForTimeout(2200);
await shot(page, "hyderabad-night");

for (const [name, lat, lon] of [
  ["everest", 28.0026, 86.8594],
  ["sahara", 23.0, 10.0],
  ["amazon", -3.0, -62.0],
  ["pacific", 0.0, -150.0],
]) {
  if (!want(name)) continue;
  await descend(page, lat, lon);
  await clickTime(page, "noon");
  await page.waitForTimeout(2200);
  await shot(page, name);
}

// Mobile portrait + landscape HUD.
for (const [name, w, h] of [["mobile-portrait", 390, 844], ["mobile-landscape", 844, 390]]) {
  if (!want(name)) continue;
  const mp = await browser.newPage({
    viewport: { width: w, height: h },
    hasTouch: true,
    isMobile: true,
    userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36",
  });
  mp.on("pageerror", (e) => console.log("PAGE-ERR:", String(e).slice(0, 200)));
  await mp.goto("http://127.0.0.1:4173/earth/");
  await mp.waitForFunction(() => window.__earth?.ready === true, null, { timeout: 90000 });
  await descend(mp, 17.385, 78.487);
  await clickTime(mp, "noon");
  await mp.waitForTimeout(1200);
  const f = fps(mp);
  await mp.screenshot({ path: `${OUT}/${TAG}-${name}.jpg`, type: "jpeg", quality: 82 });
  console.log(`SHOT ${name} fps=${await f}`);
  await mp.close();
}

await browser.close();
console.log("PROBE DONE", TAG);
