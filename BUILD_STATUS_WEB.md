# EARTH web migration — build status

_Last updated: 2026-12-30 (sandbox session on branch `arena/8dca3d7c-earth`, PR #13)._

The Unity project is frozen and untouched; everything below lives under `web/`
(plus `.github/workflows/`). Evidence labels are strict: **sandbox-browser**
means Chromium in this sandbox with SwiftShader (no GPU, no physical device).

| Milestone | Scope | Status | Evidence |
|---|---|---|---|
| M0 | Audit + plan | **PASS** | `Documentation/WEB_MIGRATION_PLAN.md` |
| M1 | Globe shell, WGS84 port, tile streaming | **PASS** | Vitest golden vectors; Playwright sandbox |
| M2 | Terrain sampler + ENU ground patch + descend/return | **PASS** (sandbox browser) | 10 new unit tests; e2e descend/walk/return, desktop + mobile-emulated |
| M3 | Player, camera, keyboard + touch controls | **PASS** (sandbox browser) | e2e: WASD walk (desktop), joystick drag (mobile-emulated) moves the player |
| M4 | Sun/sky/clouds/water/vegetation environment | **PASS** (sandbox browser) | e2e screenshots: Sahara day, Hyderabad night + local-noon jump; real solar ephemeris in the golden tests |
| M5 | GitHub Pages workflow | **ADDED — one-time enablement pending** | `.github/workflows/deploy-web.yml` builds + uploads successfully; the deploy step fails until a repo admin enables Pages (Settings → Pages → Source: GitHub Actions) — the workflow token cannot enable it (verified: API 403, run 52774605995 failed at deploy-pages). No Pages URL is claimed yet |
| M6 | Capacitor Android APK | **PASS (CI-built)** | Run 52775515724 green (JDK 21 + explicit SDK install after two diagnosed failures: setup-android action, then Java 21 source level). Release `web-5fa758a`: `EARTH-web-5fa758a-debug.apk`, 26,872,272 bytes, `com.csrgo.earth` (applicationId in committed build.gradle; workflow runs `aapt2 dump badging`). **Not yet installed/tested on a physical device** |
| M7 | PWA + bundle hygiene | **PASS** (sandbox) | Manifest + versioned service worker (bounded data cache, hydrology excluded), generated icons, vendor/app chunk split |

## Verification (latest full run, 2026-12-30)

- `npm run typecheck` — clean.
- `npm test` — **40/40** (geodesy golden incl. solar, tiling 2770 rects, quantized-mesh,
  tile client, terrain sampler vs shipped packs + independent Python cross-check).
- `npm run build` — OK; app chunk ~86 KB, Babylon vendor ~5.9 MB (gzip ~1.3 MB).
- `npm run test:e2e` (sandbox Chromium via `@sparticuz/chromium` + local NSS build) —
  **11 passed / 1 skipped** across desktop 1280×800 and Pixel-5 emulation, zero fatal
  console errors asserted. Screenshots in `web/test-results/screenshots/` (globe,
  selection, panels, Hyderabad ground + walk, Sahara, Pacific).
- `npx cap sync android` — verified locally (root-based bundle + bundled data pack
  land in the Android assets). The APK compile itself happens in CI (no Android SDK
  in this sandbox).

Not done / not claimed: physical-device testing, real Chrome on hardware, a measured
DEM (see honesty notes), GitHub Pages URL (until the one-time Pages enablement above
+ a green deploy+smoke), store-signed release APK (debug test build only).

## What ground mode actually is (data honesty)

- **Coastline & seafloor:** decoded from the shipped Natural Earth terrain pack
  (level 4, 0.25°). In this pack land is a flat 0 m base and ocean depth is
  depth-class polygons — there is no measured land elevation in the data.
- **Relief, vegetation, water details:** **procedural**, generated from
  deterministic noise shaped by the coarse (0.25°) land-cover class and clearly
  labelled "procedural scenery" in the in-app Data & accuracy panel. Hills in
  mountain regions, dunes in deserts, an ice-sheet swell near the poles — shaped
  like the regions, invented in detail. Never survey data.
- **Sun/moon:** sun from the golden-vector-verified solar module (real terminator,
  day/night cycle, time controls incl. local noon/midnight). Moon is a
  low-precision mean-longitude approximation (few degrees) — scenery only.
- **Water:** sea-level plane + lake depressions from the inland-water class.
  River ribbons exist in the hydrology pack but are not rendered yet.

## Known limitations / next steps

1. Repo admin: Settings → Pages → Source: GitHub Actions, then re-run `deploy-web.yml` (workflow_dispatch) and confirm the smoke check; only then publish the Pages URL in README.
2. Install the M6 debug APK on a physical Android device and test (touch, performance, WebGL2).
3. Visual polish candidates: rock facet read at close range, distant tree silhouettes.
4. Measured DEM ingestion (the 6 manifest sources still `not_ingested`) would replace procedural relief with real heights — the sampler seam makes that a drop-in swap of the base layer.
5. Full Meeus lunar ephemeris port (golden vectors already in repo) and hydrology ribbons.
