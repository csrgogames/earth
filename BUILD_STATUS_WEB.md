# EARTH web build status

Last updated: 2026-12-30.
Branch: `arena/8dca3d7c-earth`, based on `dbd095f` (merge of PR #12).
Authority: `EARTH_WEB_MIGRATION_MASTER_PROMPT.md` (spec v1.0);
plan: [`Documentation/WEB_MIGRATION_PLAN.md`](Documentation/WEB_MIGRATION_PLAN.md).

This file separates **code-created**, **build-passed**, **browser-tested**,
**mobile-emulated**, **physically device-tested** and **deployed**. A green
build is never reported as a tested game.

## Milestone status

| Milestone | Status | Evidence / note |
|---|---|---|
| 0 — Audit + plan | **PASS** | `Documentation/WEB_MIGRATION_PLAN.md`: pack formats, honesty constraints, architecture, pinned versions, risks, acceptance criteria |
| 1 — Browser shell + globe | **PASS (sandbox browser-tested)** | Typecheck clean; Vitest 30/30; production build OK; Playwright 7 passed / 1 skipped against the built app at `/earth/` (desktop 1280×800 + Pixel 5 emulation), zero fatal console errors asserted; real screenshots under `web/test-results/screenshots/` (git-ignored, regenerable with `npm run test:e2e`) |
| 2 — Geographic ground scene | **NOT RUN** | Globe click/tap already selects a lat/lon marker, but no descend transition, ENU terrain patch or ground collision exists yet |
| 3 — Player gameplay | **NOT RUN** | No player controller, WASD movement, jump/gravity or touch joystick yet (mobile viewport currently renders/selects on the globe only) |
| 4 — Earth environment | **NOT RUN** | Solar-position math is ported and golden-vector tested, but the scene still uses a fixed viewer key light; no sun/terminator wiring, sky, clouds, water, vegetation or quality presets yet |
| 5 — GitHub Pages | **NOT RUN** | No `deploy-web.yml`, no deployment, **no public URL is claimed**. The build is Pages-shaped (`/earth/` base, no hard-coded leading-slash asset paths) |
| 6 — Capacitor APK | **NOT RUN** | `web/capacitor.config.ts` exists (`com.csrgo.earth`); no Android project, no workflow, no APK artifact, package ID not yet verified from an APK |
| 7 — PWA + optimisation | **NOT RUN** | No manifest/service worker yet; bundle size not yet optimised (see Known issues) |

## Milestone 1 — what is implemented

- `web/` Vite + TypeScript + Babylon.js app with exact-pinned deps and a
  committed lockfile (`@babylonjs/core` 8.49.7, Vite 6.4.6, TypeScript
  5.9.3, Vitest 3.2.7, Playwright 1.66.1, Capacitor 7.6.11).
- Responsive shell: branded loading screen with real progress, readable
  error panel (never a blank screen), WebGL2 pre-check with an unsupported
  message, context-lost/restored overlay, resize and visibility
  pause/resume, Esc closes panels.
- Correctly oriented WGS84 ellipsoid globe (north up, east right, not
  mirrored — verified by screenshot **and** by readouts: after rotating to
  the Americas the centre reads `42.6797° N, 134.3345° W` over North
  America). ECEF→Babylon mapping is `(x, z, y)`; see the comment in
  `web/src/scene/globe.ts` for why the earlier `(x, z, −y)` guess produced
  sign-flipped longitudes.
- Globe texture streamed per tile: level-2 imagery stitch = 32 JPEG tiles
  (diagnostics run: 207.8 KiB downloaded). Terrain/hydrology/land-cover
  packs are staged into the build by `web/scripts/stage-data.mjs` but are
  not fetched wholesale at startup.
- Orbit/zoom camera, Reset view, click/tap globe selection with marker and
  lat/lon chip, live centre-coordinate and UTC clock chips.
- Honest **Data & accuracy** panel (coarse 0.25° terrain base ≠ measured
  DEM; shaded-relief imagery ≠ elevation; 0.25° land cover ≠ ESA
  WorldCover 10 m; climatology ≠ forecast) and a working **Diagnostics**
  panel (version, build SHA, Babylon version, WebGL2, renderer, DPR,
  canvas size, tile counters, last error).
- Geospatial ports with tests: WGS84 geodetic↔ECEF, ENU frame + inverses,
  wrapping/poles/antimeridian, haversine/bearing/destination, Julian day
  (UTC + terrestrial ΔT), NOAA/Meeus solar terms/position, geographic
  quadtree tiling, gzip quantized-mesh decoder, base-aware tile client
  with bounded LRU cache and abort handling.

## Commands and results (final gates, 2026-12-30)

```bash
cd web
npm run typecheck   # tsc --noEmit — clean
npm test            # Vitest — 4 files, 30 tests passed
npm run build       # Vite production build — OK (chunk-size warning, see below)
npm run test:e2e    # Playwright — 7 passed, 1 skipped (see sandbox note)
```

Golden-vector coverage asserted by the unit suite: 10 locations
(ECEF/ENU round-trips), 45 bearings, 45 distances, 30 destinations,
7 Julian days (UTC + terrestrial), 70 solar positions, 2,730 tiling
rectangles + 40 point-lookup cases, plus real shipped `.terrain` tiles
decoded against `data/pack/terrain/tiles.json` counts.

### Sandbox browser note (evidence honesty)

Playwright's browser CDN is unreachable from this sandbox, so the e2e runs
used `EARTH_CHROMIUM_PATH` pointing at Chromium 158.0.8127.0
(`@sparticuz/chromium` 158.0.1, GitHub-hosted) with locally built
Mozilla NSPR/NSS donor libraries under `/tmp/nsslibs` (sandbox-only, not
committed). The diagnostic screenshot therefore reports an ANGLE/SwiftShader
renderer. CI/other machines should use the standard
`npx playwright install chromium`. Results are reported above as
**sandbox browser-tested + mobile-emulated** — not physical-device tested.

### Screenshots (real captures from the e2e runs)

Under `web/test-results/screenshots/` (regenerated by `npm run test:e2e`):

- `desktop-globe.png` — globe at lon 0° (Africa/Europe/Asia, north up)
- `desktop-globe-selected.png` — after drag+click: marker on the
  California coast, `Selected: 41.1255° N, 125.0166° W`
- `desktop-diagnostics.png` — Diagnostics panel (Babylon 8.49.7, WebGL2
  supported, tile counters)
- `desktop-data-panel.png` / `mobile-data-panel.png` — Data & accuracy
- `mobile-globe.png`, `mobile-globe-selected.png`, `mobile-diagnostics.png`
  — Pixel 5 emulated viewport

## Known issues

- **Bundle size:** main JS chunk is 5,932,170 bytes minified (1,302,270
  gzip) because the `@babylonjs/core` barrel import pulls the full library.
  Must be reduced (submodule imports / code-splitting) before any
  performance or startup-budget claim; tracked for Milestone 7.
- **Staged data in `dist/`:** `stage-data` copies all packs (~21 MB:
  terrain 684 files, imagery 683, hydrology 847, landcover 3) so Pages/dev
  can serve any tile per-request. Initial load fetches only the 32 globe
  tiles, but revisit staging scope before the Pages milestone.
- **Lighting:** fixed viewer key light in Milestone 1. The tested solar
  module is not wired to the scene yet (Milestone 4).
- **Lunar port:** not yet ported to TypeScript (70 lunar golden vectors
  not asserted in web tests yet).
- **Hydrology `.hyd` decoder:** not yet written (Milestone 4; read the
  Python encoder first, add golden tests before claiming water support).
- **Unity track:** preserved unchanged; the on-device instant-close issue
  (`QA_REPORT.md` #14) is superseded by this migration and no Unity APK
  build is attempted during it.

## Next actions (Milestone 2, in order)

1. Terrain sampler over decoded quantized-mesh tiles (bilinear height
   sampling) with unit tests against shipped tiles.
2. Globe→ground transition: from the selected lat/lon, continuous camera
   move into a local ENU frame; terrain patch built from real `.terrain`
   tiles around the anchor (dateline/pole-safe tile neighbourhoods).
3. Ground-height collision surface + spawn anchoring; provenance panel
   updated for the ground scene (still honestly labelled coarse-base data).
4. Browser evidence: coordinates round-trip across the transition;
   desktop + mobile screenshots of the anchored ground scene; no fatal
   console errors.
