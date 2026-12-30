# EARTH Web Migration Plan

**Status: Milestones 0–4 PASS and M7 implemented in sandbox browser tests (see BUILD_STATUS_WEB.md); M5 Pages workflow and M6 Capacitor APK workflow added — Pages URL/APK claimed only after their CI runs verify. Unity remains frozen during migration.
Base commit: `dbd095f` (merge of PR #12). Branch: `arena/8dca3d7c-earth`.
Authority: `EARTH_WEB_MIGRATION_MASTER_PROMPT.md` (spec v1.0), priority order
§20: reliable browser startup → real globe → geographic ground scene →
playable movement → mobile controls → GitHub Pages → Capacitor APK →
advanced Earth systems.

The Unity project, the Python pipeline and all datasets are **preserved
unchanged**. The web implementation is additive under `web/`. No Unity APK
build is attempted during the migration.

---

## 1. Repository audit (Milestone 0 findings)

### 1.1 What exists and is verified (from `BUILD_STATUS.md`, `data/manifest.json`)

| Asset | Verified fact |
|---|---|
| Geodesy reference | Python `DataPipeline/earthpy/geodesy.py` + C# mirror `Assets/Geospatial/Runtime/EarthGeodetic.cs`, kept in agreement by `Assets/Geospatial/Tests/EditMode/GeospatialGoldenVectors.json` (schema `earth-golden-vectors/1`; 10 locations, 45 bearings, 45 distances, 30 destinations, 7 Julian days, 70 solar, 70 lunar, 2770 tiling entries) |
| Tiling scheme | Geographic (EPSG:4326) quadtree: `nx = 2 << level`, `ny = 1 << level`; tile (0,0) spans the whole globe; y grows northward from −90° |
| Terrain pack | `data/pack/terrain/`, quantized-mesh-1.0, gzip-compressed `.terrain`, levels 0–4, 33×33 grid, 682 tiles, 3.2 MB. Source: Natural Earth 1:10m vectors at 0.25° — **coarse base, land at 0 m, ocean bathymetry depth classes; NOT a measured DEM** |
| Imagery pack | `data/pack/imagery/`, 256×256 JPEG, levels 0–4, 682 tiles, 6.3 MB. Source: Natural Earth shaded relief — **appearance only, never a height source** |
| Hydrology pack | `data/pack/hydrology/`, gzip `.hyd`, levels 0–5, 846 tiles, 17 MB. Rivers/lake centrelines from Natural Earth vectors. Browser decoder not yet written (codec in `DataPipeline/earthpy/`) |
| Land-cover pack | `data/pack/landcover/`, 1440×720 @ 0.25°, 13 classes + ocean/unknown, PNG runtime raster, 72 KB. **Coarse classification, NOT ESA WorldCover 10 m** |
| Base grids | `data/base/*.tif` GeoTIFF @ 0.25° (land mask, bathymetry depth, base surface). Not consumed by the browser v1 (no GeoTIFF decoder pinned); terrain heights + land-cover PNG cover the v1 needs |
| Datasets | 8 in `data/manifest.json`: 2 ingested (Natural Earth vectors, Natural Earth relief raster), **6 explicitly `not_ingested`** (ETOPO 2022, Copernicus DEM, GMTED, ESA WorldCover, HydroBASINS, …) with reasons recorded |
| Unity status | Compiles/passes CI; APKs built in CI but **close immediately on the owner's device** (`QA_REPORT.md` issue #14, PRs #6–#12). Superseded by this migration; Unity tree frozen as reference |

### 1.2 Data honesty constraints the web UI must state

- Terrain is a coarse 0.25° base model, not measured high-resolution DEM.
- Imagery is shaded relief (a rendering), not elevation data.
- Land cover is 0.25° classes, not ESA WorldCover 10 m.
- Weather (when added) is climatology, not a live forecast.
- Bathymetry is depth-class polygons, not a measured bathymetric grid.
- Attribution: Natural Earth (public domain; crediting requested).

### 1.3 Formats the browser can consume directly (no converter needed)

| Pack | Browser consumption | Work needed |
|---|---|---|
| Imagery JPEG tiles | `<img>`/canvas stitching → Babylon `DynamicTexture` (Babylon 8 removed `CanvasTexture`; `update()` uploads the canvas) | Tile client + stitcher |
| Terrain `.terrain` | gzip → quantized-mesh decode (`DecompressionStream('gzip')`) | TS port of `QuantizedMeshTile.cs`, verified against the Python encoder vectors and a real tile |
| Land cover PNG | Canvas texture + pixel sampling by lat/lon | Sampling helper |
| Hydrology `.hyd` | Custom gzip format | Decoder port (Milestone 4); read `DataPipeline/earthpy/hydrology*.py` first |
| Catalogs (`tiles.json`, `layer.json`, `landcover.json`) | `fetch` JSON | Typed readers |

Staging: `data/pack/*` is copied to `web/public/data/{terrain,imagery,hydrology}`
by `web/scripts/stage-data.mjs` (git-ignored output) so Vite serves it in dev,
builds it into `dist/`, and GitHub Pages deploys it. Tile requests are always
relative to the Vite base (`import.meta.env.BASE_URL`) — never a leading `/`.

## 2. Architecture

```
web/
  index.html              shell: canvas, loading/error overlays, panels, toolbar
  vite.config.ts          base from VITE_BASE (default /earth/), host 0.0.0.0
  src/
    main.ts               boot, lifecycle, picking, UI wiring, diagnostics glue
    style.css
    geo/geodesy.ts        WGS84 port of EarthGeodetic.cs (+ ΔT): geodetic↔ECEF,
                          ENU frame, haversine/bearing/destination, Julian day,
                          solar terms/position. Golden-vector tested.
    geo/tiling.ts         Geographic quadtree port: rectangle, tileForPoint,
                          children, ancestor, dateline-wrapped neighbours.
    geo/quantizedMesh.ts  quantized-mesh-1.0 decoder port (gzip-aware).
    data/tileClient.ts    base-aware tile URL builder, fetch + bounded LRU cache,
                          AbortSignal cancellation, stats for diagnostics.
    data/terrainSampler.ts (M2) height sampling/interpolation over decoded tiles.
    scene/globe.ts        ellipsoid globe mesh (ECEF→Babylon (x, z, −y)), stitched
                          imagery texture, globe picking (point→lat/lon), marker.
    scene/ground.ts       (M2) ENU terrain patch + player spawn anchoring.
    scene/environment.ts  (M4) sun/sky/water/clouds from the astronomy module.
    player/player.ts      (M3) third-person controller: walk/run/jump/gravity.
    diagnostics.ts        version/engine/renderer/DPR/quality/tile counts/errors.
  tests/                  Vitest: golden vectors, tiling, mesh codec, URL/cache.
  e2e/                    Playwright smoke + screenshot evidence.
  scripts/stage-data.mjs  copies ../data/pack into public/data (git-ignored).
  capacitor.config.ts     (M6) appId com.csrgo.earth, appName EARTH.
```

Key decisions:

- **Stack (exact-pinned, lockfile committed):** Babylon.js `8.49.7` (no
  `@babylonjs/gui`/loaders/Havok in v1 — DOM UI for accessibility, custom
  controller physics), Vite `6.4.6`, TypeScript `5.9.3`, Vitest `3.2.7`,
  Playwright `1.66.1`, Capacitor `7.6.11` (core/cli/android). Rationale:
  latest patches of majors whose APIs are verifiable here; no floating
  `latest` anywhere; upgrades are deliberate PRs.
- **WebGL2 baseline.** Checked before engine creation; friendly unsupported
  panel if absent. WebGPU not targeted in v1.
- **Scale strategy.** Globe rendered at radius 100 units (ellipsoid from
  WGS84 ECEF, scaled). Ground scenes use a local ENU frame in metres with the
  origin at the anchor point (floating origin — no float32 jitter, no fake
  teleports: the descend path is a continuous camera move in ECEF-aware
  space, then the ground frame becomes active).
- **ECEF→Babylon mapping `(x, z, −y)`** (proper rotation, north up,
  east right, no mirroring). Verified by screenshot against known geography.
- **Tile streaming.** Requests are per-tile with a bounded cache and
  cancellation; the full packs are deployed but never fetched wholesale.
- **Honest provenance UI** ("Data & accuracy" panel) from day one.

## 3. Milestones and measurable acceptance criteria

| # | Scope | Pass evidence required |
|---|---|---|
| 0 | Audit + this plan | This document; pack/format inventory above |
| 1 | Browser shell + globe | `npm ci`, typecheck, Vitest green incl. golden vectors; production build; Playwright loads built app at `/earth/`, canvas renders non-empty globe screenshot, zero fatal console errors; WGS84 + tiling + codec tests pass |
| 2 | Geographic ground scene | Select lat/lon on globe → continuous descend into ENU-anchored terrain patch built from real `.terrain` tiles; coordinates round-trip; provenance panel visible; screenshot of ground scene |
| 3 | Player gameplay | Third-person walk/run/jump with gravity + terrain collision; WASD/mouse-orbit; touch joystick + buttons at mobile viewport; automated movement test + recorded/screenshot evidence |
| 4 | Earth environment | Sun position from date/time/location (golden-vector tested) drives light/terminator; sky, basic clouds, water where hydrology data supports it, land-cover vegetation; quality presets change DPR/shadows/LOD; FPS measured and reported honestly |
| 5 | GitHub Pages | `deploy-web.yml` green; public URL fetched and smoke-checked under `/earth/`; build SHA visible in app; URL recorded in README only after verification |
| 6 | Capacitor APK | `android-web-apk.yml`; debug APK artifact exists; package ID `com.csrgo.earth` verified from the APK; install/launch `NOT RUN` unless a device is actually available |
| 7 | PWA + optimisation | Manifest/icons, versioned service worker with old-cache cleanup, offline fallback; performance report; final QA report |

Status is tracked in `BUILD_STATUS_WEB.md` with PASS / PARTIAL / BLOCKED /
NOT RUN per milestone plus evidence links. Green build ≠ tested: browser,
mobile-emulation, physical-device and APK results are always reported
separately.

## 4. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Babylon 8.x API drift vs. known-good patterns | Typecheck + real browser run gate every milestone; only core APIs used (Engine/Scene/camera/lights/mesh/materials) |
| Playwright browser download blocked in the sandbox (CDN not allow-listed) | Fallback: GitHub-hosted Chromium (`@sparticuz/chromium`) + `playwright-core`; CI uses the standard install either way |
| `.hyd` hydrology codec is repo-custom | Milestone 4 starts by reading the Python encoder; decoder gets golden tests before any water feature claims support |
| Coarse 0.25° base = flat land in most places | Honest UI labelling; terrain still real data (bathymetry + coarse relief); measured DEM is a separate future pipeline task, never faked with noise |
| GitHub Pages size (26 MB packs) | Well under the 1 GB site limit; initial load fetches only ~32 imagery tiles (level-2 stitch) |
| Capacitor toolchain absent locally | APK built in GitHub Actions (Java/Android SDK on runners); local `cap sync` only if the SDK is present; package ID verified from the artifact |
| WebGL2 unavailable (old devices) | Explicit unsupported panel; Capacitor's Android WebView is WebGL2-capable on supported Android versions |

## 5. Commands (from `web/`)

```bash
npm ci            # exact versions from package-lock.json
npm run dev       # Vite dev server (stages data first)
npm run typecheck
npm test          # Vitest unit tests (golden vectors…)
npm run build     # production build to dist/ (base /earth/ by default)
npm run preview   # serve the built app
npm run test:e2e  # Playwright against the built app + screenshots
```
