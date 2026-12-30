import { defineConfig, devices } from "@playwright/test";

// E2E runs against the PRODUCTION build served at the GitHub Pages subpath
// (/earth/), so base-path bugs that only appear in deployment are caught here.
export default defineConfig({
  testDir: "./e2e",
  timeout: 90_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: "http://127.0.0.1:4173/earth/",
    trace: "retain-on-failure",
    // Sandbox fallback: when the Playwright CDN is unreachable, point
    // EARTH_CHROMIUM_PATH at a local Chromium (e.g. @sparticuz/chromium).
    launchOptions: process.env.EARTH_CHROMIUM_PATH
      ? {
          executablePath: process.env.EARTH_CHROMIUM_PATH,
          args: ["--no-sandbox", "--disable-dev-shm-usage"],
        }
      : undefined,
  },
  projects: [
    {
      name: "desktop",
      use: { browserName: "chromium", viewport: { width: 1280, height: 800 } },
    },
    {
      name: "mobile",
      use: { ...devices["Pixel 5"] },
    },
  ],
  webServer: {
    command: "npm run build && npm run preview",
    url: "http://127.0.0.1:4173/earth/",
    reuseExistingServer: !process.env.CI,
    timeout: 300_000,
  },
});
