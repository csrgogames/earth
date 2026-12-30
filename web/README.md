# EARTH — web version

Browser-first Babylon.js migration of EARTH. The Unity project in `../Assets`
and the Python pipeline in `../DataPipeline` are preserved unchanged; this
app is additive under `web/`. Status and evidence live in
[`../BUILD_STATUS_WEB.md`](../BUILD_STATUS_WEB.md); the audit and plan are in
[`../Documentation/WEB_MIGRATION_PLAN.md`](../Documentation/WEB_MIGRATION_PLAN.md).

## Quick start

Requires Node 20+.

```bash
cd web
npm ci
npm run dev
```

`predev`/`prebuild` automatically stage the geospatial packs from
`../data/pack` into `public/data/` (git-ignored) via
`scripts/stage-data.mjs`, so dev, production builds and GitHub Pages all
serve tiles from the same committed source data.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Vite dev server (stages data first) |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` | Vitest unit tests (geodesy golden vectors, tiling, codec, tile client) |
| `npm run build` | Production build to `dist/` (base `/earth/` by default; override with `VITE_BASE=/`) |
| `npm run preview` | Serve the production build |
| `npm run test:e2e` | Playwright against the built app at `/earth/` + screenshots in `test-results/screenshots/` |
| `npm run cap:sync` | Capacitor sync (Android project arrives in Milestone 6) |
| `npm run android:debug` | Capacitor sync + debug APK build (Milestone 6) |

All dependency versions are exact-pinned in `package.json` with a committed
`package-lock.json` (`@babylonjs/core` 8.49.7, Vite 6.4.6, TypeScript 5.9.3,
Vitest 3.2.7, Playwright 1.66.1, Capacitor 7.6.11). Do not float versions.

For Playwright in sandboxes where the Playwright CDN is unreachable, point
`EARTH_CHROMIUM_PATH` at a local Chromium (see `playwright.config.ts`); CI
should use the standard `npx playwright install chromium`.

## What works today (Milestone 1)

- Loading/error/context-lost shell; WebGL2 required (readable unsupported
  message otherwise).
- A correctly oriented WGS84 ellipsoid globe (north up, east right)
  textured from streamed level-2 Natural Earth imagery tiles, with
  orbit/zoom, Reset view, and click/tap selection reporting lat/lon.
- WGS84 utilities (geodetic↔ECEF, ENU frames, haversine/bearing/
  destination, Julian day, solar position) ported from the repo's C#/Python
  reference and asserted against the committed golden vectors.
- Quantized-mesh terrain decoder, geographic tiling, and a base-aware tile
  client (bounded LRU cache, cancellation) ready for the ground scene.
- **Data & accuracy** panel stating the honest data limits, and a working
  **Diagnostics** panel (version, build SHA, engine, renderer, DPR, tile
  counters, last error).

Not yet implemented: ground-level terrain/player gameplay (Milestone 2–3),
sun/sky/water/environment wiring (Milestone 4), GitHub Pages deployment
(Milestone 5), Capacitor APK (Milestone 6), PWA (Milestone 7). No public
URL or APK is claimed until verified — see `../BUILD_STATUS_WEB.md`.

## Layout

```
index.html                 shell: canvas, overlays, panels, toolbar
src/main.ts                boot, lifecycle, picking, UI wiring
src/geo/geodesy.ts         WGS84 + solar port (golden-vector tested)
src/geo/tiling.ts          geographic quadtree port
src/geo/quantizedMesh.ts   quantized-mesh-1.0 decoder (gzip-aware)
src/data/tileClient.ts     base-aware tile fetching + LRU cache
src/scene/globe.ts         ellipsoid globe + stitched imagery + picking
src/diagnostics.ts         diagnostics collector
tests/                     Vitest suites
e2e/                       Playwright smoke + screenshot evidence
scripts/stage-data.mjs     copies ../data/pack into public/data
capacitor.config.ts        appId com.csrgo.earth (Milestone 6)
```

## Data honesty

Terrain is a coarse 0.25° Natural Earth base (land at base level, ocean
depth classes) — **not** a measured DEM. Globe imagery is Natural Earth
shaded relief (appearance only, never heights). Land cover is 0.25°
classes, **not** ESA WorldCover 10 m. Provenance: `../data/manifest.json`.
