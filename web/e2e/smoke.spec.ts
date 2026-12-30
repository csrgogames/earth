// Playwright smoke + evidence tests against the PRODUCTION build served at
// the GitHub Pages subpath (/earth/). Screenshots are real captures from
// these runs (test-results/screenshots/), never fabricated.

import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";

const SHOTS = "test-results/screenshots";

test.beforeAll(() => {
  mkdirSync(SHOTS, { recursive: true });
});

async function gotoReadyGlobe(page: Page): Promise<void> {
  await page.goto("/");
  await expect(page.locator("#renderCanvas")).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => (window as { __earth?: { ready: boolean } }).__earth?.ready ?? false), {
      timeout: 45_000,
    })
    .toBe(true);
  await expect(page.locator("#loadingScreen")).toHaveClass(/hidden/);
  await expect(page.locator("#loadingScreen")).toBeHidden();
}

function collectConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      errors.push(msg.text());
    }
  });
  page.on("pageerror", (err) => errors.push(String(err)));
  return errors;
}

test("globe renders with no console errors and a real screenshot", async ({ page }, testInfo) => {
  const errors = collectConsoleErrors(page);
  await gotoReadyGlobe(page);

  // The canvas has a real drawing buffer and the centre readout is sane.
  const centre = await page.evaluate(() => {
    const earth = (window as { __earth?: { getCenterLatLon: () => { latitude: number; longitude: number } } }).__earth;
    return earth?.getCenterLatLon();
  });
  expect(centre).toBeDefined();
  expect(Math.abs(centre!.latitude)).toBeLessThanOrEqual(90);
  expect(Math.abs(centre!.longitude)).toBeLessThanOrEqual(180);

  const bufferWidth = await page.evaluate(() => document.querySelector<HTMLCanvasElement>("#renderCanvas")?.width ?? 0);
  expect(bufferWidth).toBeGreaterThan(0);

  await page.screenshot({ path: `${SHOTS}/${testInfo.project.name}-globe.png` });
  expect(errors, `console errors during load: ${errors.join(" | ")}`).toEqual([]);
});

test("drag rotates the globe; click selects a geographic point", async ({ page }, testInfo) => {
  const isMobile = (testInfo.project.name ?? "").includes("mobile");
  await gotoReadyGlobe(page);


  if (!isMobile) {
    const before = await page.evaluate(() => (window as unknown as { __earth?: { camera: { alpha: number } } }).__earth?.camera.alpha ?? 0);
    const box = await page.locator("#renderCanvas").boundingBox();
    expect(box).not.toBeNull();
    const cx = box!.x + box!.width / 2;
    const cy = box!.y + box!.height / 2;
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx + 240, cy + 40, { steps: 14 });
    await page.mouse.up();

    await expect
      .poll(async () => {
        const alpha = await page.evaluate(() => (window as unknown as { __earth?: { camera: { alpha: number } } }).__earth?.camera.alpha ?? 0);
        return Math.abs(alpha - before);
      })
      .toBeGreaterThan(0.05);

    // A plain click (no drag) drops the selection marker.
    await page.mouse.click(cx, cy);
  } else {
    const box = await page.locator("#renderCanvas").boundingBox();
    expect(box).not.toBeNull();
    const cx = box!.x + box!.width / 2;
    const cy = box!.y + box!.height / 2;
    await page.touchscreen.tap(cx, cy);
  }

  await expect
    .poll(async () => page.evaluate(() => (window as unknown as { __earth?: { getSelected: () => unknown } }).__earth?.getSelected() ?? null), { timeout: 10_000 })
    .not.toBeNull();

  const selectedText = await page.locator("#selectedChip").textContent();
  expect(selectedText).toMatch(/Selected:/);

  await page.screenshot({ path: `${SHOTS}/${testInfo.project.name}-globe-selected.png` });
});

test("mobile viewport: no horizontal overflow", async ({ page }, testInfo) => {
  test.skip(!(testInfo.project.name ?? "").includes("mobile"), "mobile project only");
  await gotoReadyGlobe(page);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
  await page.screenshot({ path: `${SHOTS}/${testInfo.project.name}-globe.png` });
});

test("Data & accuracy and Diagnostics panels open with honest content", async ({ page }, testInfo) => {
  await gotoReadyGlobe(page);

  await page.click("#btnData");
  await expect(page.locator("#panelData")).toHaveClass(/open/);
  await expect(page.locator("#panelData")).toContainText("not a measured high-resolution DEM");
  await page.waitForTimeout(450);
  await page.screenshot({ path: `${SHOTS}/${testInfo.project.name}-data-panel.png` });

  await page.click("#btnCloseData");
  await expect(page.locator("#panelData")).not.toHaveClass(/open/);
  await page.click("#btnDiag");
  await expect(page.locator("#panelDiag")).toHaveClass(/open/);
  await expect(page.locator("#diagBody")).toContainText("Babylon.js:");
  await expect(page.locator("#diagBody")).toContainText("WebGL2: supported");
  await page.waitForTimeout(450);
  await page.screenshot({ path: `${SHOTS}/${testInfo.project.name}-diagnostics.png` });
});

interface EarthHandleShape {
  ready: boolean;
  getMode: () => string;
  descendTo: (lat: number, lon: number) => Promise<void>;
  getPlayerPosition: () => { x: number; y: number; z: number } | null;
  getAnchor: () => { latitude: number; longitude: number } | null;
}

async function handle(page: Page): Promise<EarthHandleShape> {
  const h = await page.evaluate(() => (window as { __earth?: EarthHandleShape }).__earth ?? null);
  expect(h).not.toBeNull();
  return h as EarthHandleShape;
}

test("ground mode: descend to Hyderabad, explore on foot, return to globe", async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  const isMobile = (testInfo.project.name ?? "").includes("mobile");
  const errors = collectConsoleErrors(page);
  await gotoReadyGlobe(page);
  void handle;
  await page.evaluate(
    ([lat, lon]) => (window as { __earth?: EarthHandleShape }).__earth?.descendTo(lat, lon),
    [17.385, 78.487],
  );
  await expect
    .poll(async () => page.evaluate(() => (window as { __earth?: EarthHandleShape }).__earth?.getMode() ?? ""), {
      timeout: 90_000,
    })
    .toBe("ground");

  await expect(page.locator("body")).toHaveClass(/mode-ground/);
  await expect(page.locator("#groundCoordsChip")).toContainText("17.");
  const anchor = await page.evaluate(() => (window as { __earth?: EarthHandleShape }).__earth?.getAnchor());
  expect(anchor?.latitude).toBeCloseTo(17.385, 2);
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${SHOTS}/${testInfo.project.name}-ground-hyderabad.png` });

  const spawnPos = await page.evaluate(() => {
    const p = (window as { __earth?: EarthHandleShape }).__earth?.getPlayerPosition();
    return p ? { x: p.x, y: p.y, z: p.z } : null;
  });
  expect(spawnPos).not.toBeNull();

  if (!isMobile) {
    await page.keyboard.down("KeyW");
    await expect
      .poll(
        async () => {
          const p = await page.evaluate(() => {
            const pos = (window as { __earth?: EarthHandleShape }).__earth?.getPlayerPosition();
            return pos ? { x: pos.x, z: pos.z } : null;
          });
          if (!p || !spawnPos) return 0;
          return Math.hypot(p.x - spawnPos.x, p.z - spawnPos.z);
        },
        { timeout: 30_000 },
      )
      .toBeGreaterThan(0.8);
    await page.keyboard.up("KeyW");
  } else {
    const box = await page.locator("#joystick").boundingBox();
    expect(box).not.toBeNull();
    const cx = box!.x + box!.width / 2;
    const cy = box!.y + box!.height / 2;
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx, cy - box!.height * 0.3, { steps: 6 });
    await expect
      .poll(
        async () => {
          const p = await page.evaluate(() => {
            const pos = (window as { __earth?: EarthHandleShape }).__earth?.getPlayerPosition();
            return pos ? { x: pos.x, z: pos.z } : null;
          });
          if (!p || !spawnPos) return 0;
          return Math.hypot(p.x - spawnPos.x, p.z - spawnPos.z);
        },
        { timeout: 30_000 },
      )
      .toBeGreaterThan(0.8);
    await page.mouse.up();
  }
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${SHOTS}/${testInfo.project.name}-ground-walk.png` });

  if (!isMobile) {
    await page.keyboard.press("Escape");
  } else {
    await page.click("#btnGlobe");
  }
  await expect
    .poll(async () => page.evaluate(() => (window as { __earth?: EarthHandleShape }).__earth?.getMode() ?? ""), {
      timeout: 30_000,
    })
    .toBe("globe");
  expect(errors, `console errors in ground mode: ${errors.join(" | ")}`).toEqual([]);
});

test("ground mode: desert and ocean descents render water and dunes", async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  const errors = collectConsoleErrors(page);
  await gotoReadyGlobe(page);

  await page.evaluate(
    ([lat, lon]) => (window as { __earth?: EarthHandleShape }).__earth?.descendTo(lat, lon),
    [23.0, 10.0],
  );
  await expect
    .poll(async () => page.evaluate(() => (window as { __earth?: EarthHandleShape }).__earth?.getMode() ?? ""), {
      timeout: 90_000,
    })
    .toBe("ground");
  await expect(page.locator("#groundCoordsChip")).toContainText("desert");
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${SHOTS}/${testInfo.project.name}-ground-sahara.png` });

  // Relocate straight to open ocean: the player should stand at sea level.
  await page.evaluate(
    ([lat, lon]) => (window as { __earth?: EarthHandleShape }).__earth?.descendTo(lat, lon),
    [0.0, -150.0],
  );
  await expect
    .poll(async () => page.evaluate(() => (window as { __earth?: EarthHandleShape }).__earth?.getMode() ?? ""), {
      timeout: 90_000,
    })
    .toBe("ground");
  await page.waitForTimeout(600);
  const oceanY = await page.evaluate(() => (window as { __earth?: EarthHandleShape }).__earth?.getPlayerPosition()?.y ?? Number.NaN);
  expect(Math.abs(oceanY)).toBeLessThan(1.5);
  await page.screenshot({ path: `${SHOTS}/${testInfo.project.name}-ground-pacific.png` });
  expect(errors, `console errors in desert/ocean mode: ${errors.join(" | ")}`).toEqual([]);
});
