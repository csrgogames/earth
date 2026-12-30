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
