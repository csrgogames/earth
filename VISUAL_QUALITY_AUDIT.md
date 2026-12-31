# Visual Quality Audit — AAA Reconstruction (Temperate Forest Showcase)

Date: 2026-12-30 · Branch: `arena/8dca3d7c-earth` · Supersedes `VISUAL_QA_REPORT.md`
for this reconstruction cycle.

## Method (evidence standard)

All imagery below is from the **actual running application** (production Vite
build served locally), captured with headless Chromium (sandbox SwiftShader
WebGL) at 1280×800 desktop and 390×844 portrait-skewed viewports, through
iterative probe → inspect → fix cycles (`diag41`–`diag52`, scripts removed
after use; screenshots retained under `docs/screenshots/aaa-*.jpg`).
Placement/aliveness was additionally verified with in-page instance-count and
height dumps (quoted per section). No downloaded, editor, or reference imagery
is used as evidence. External asset libraries (e.g. Poly Haven) were
unreachable from the sandbox, so **all textures/geometry are procedural**
(licence-clean by construction); no third-party assets were incorporated.

## Honest headline

The build is **not photoreal AAA** and must not be described as such. It is a
stylised-realist procedural world. The temperate-forest showcase gate is
substantially improved and playable (lake centred on first paint, dense
mixed forest, layered understory, wind), but acceptance categories E
(shadows) and G (device performance) remain **unverified on real hardware**,
and several fidelity ceilings are documented below.

## Category verdicts (A–H)

### A. Globe render — PASS (sandbox), with one known gap
- `aaa-globe.jpg`: coloured continents/oceans (land-cover colouriser over the
  grayscale imagery pack), procedural cloud layer drifting.
- `aaa-portrait.jpg`: whole disc now fits portrait width (aspect-fit home
  radius added this cycle; previously overfilled the frame).
- **Gap:** no atmosphere rim. Two attempts failed against Babylon 8 with this
  ellipsoid: a custom fresnel ShaderMaterial never compiled under the B8
  pipeline, and a StandardMaterial fresnel shell occluded the planet (black
  disc) in both cull orientations. The shell was removed rather than shipped
  broken; clouds retained. See `scene/globe.ts` comment.

### B. Terrain elevation/materials — PARTIAL PASS
- Real sampler heights (charted base + class relief + micro-relief), PBR
  dielectric material, class-aware detail tiles (forest floor / sand / snow —
  desert previously wore the green forest tile), enriched vertex colours with
  wet-shore/litter/gravel bands.
- Showcase carve (lake bowl + river channel, ≤1.6 km box, never raises
  charted seabed) verified by height dumps: spawn +51.9 m, lake floor −2.5 m,
  river −1.5 m (`tests/showcaseBiome.test.ts`, 13 tests).
- **Limits:** patch-mesh faceting is visible at grazing angles and low sun
  (12 m-class cells at the performance tier); texture repeat (9 m/tile) only
  partly masks it. This is the main "low-poly" tell in close-ups.

### C. Biome vegetation + wind — PASS (sandbox)
- Five procedural species (oak/birch/pine/palm/acacia) with displaced canopies,
  limb-built trunks, bark/leaf detail (tiled to avoid close-up stretch).
- Biome profiles keyed by land-cover class × latitude band × altitude ×
  moisture field (`scene/biome.ts`, unit-tested). See
  `BIOME_IMPLEMENTATION_REPORT.md` for per-site instance counts.
- Layered near-field: grass cards, ferns, flowers, shoreline reeds, plus logs
  and shore boulders; spawn pad kept clear of trunks/logs.
- Wind: CPU sway (~12 Hz matrix updates) — `aaa-wind-a.jpg` vs `aaa-wind-b.jpg`
  taken 2.8 s apart show fern/grass cards displaced between frames.
- **Limits:** canopies are displaced spheres (stylised); tropical spawn
  foreground can read as forest-edge clearing for the first ~20 m.

### D. Water/shorelines — PARTIAL PASS
- Lake + river at the showcase with wet-mud/litter vertex bands, reeds at the
  waterline (`aaa-showcase-shore.jpg`), animated ripple normal-ish detail via
  scrolling ripple texture, sun glint (specular power 260).
- **Limits:** no planar reflections (specular only); no transparent shallow
  gradient — shoreline transition is vertex-colour banding, abrupt at some
  angles. Far-shore trees at h≈0.5 m can read as standing in the shallows.

### E. Sky/light/fog/shadows — PARTIAL PASS, shadows UNVERIFIED
- Geographically correct sun (golden-vector-tested solar position; azimuth
  conversion via `azimuthFromNorth`), keyframed sky palette incl. a warm
  golden hour (`aaa-showcase-evening.jpg`, 19:15 UTC WNW view), EXP2 fog by
  solar altitude, ground-mist billboards by the lake, stars at night.
- **Shadows:** cascaded shadow generator is retained, but the sandbox GPU
  (SwiftShader) provably cannot render shadow maps (pre-reconstruction giant-
  caster experiment: no shadow reproduced). **On-device shadow behaviour is
  unverified** and is explicitly not claimed fixed.

### F. Character/camera — PARTIAL PASS
- Procedural articulated explorer (cap/backpack/straps, gait incl.
  jump/land, terrain-height foot clamp). Front view verified
  (`aaa-character.jpg`) and back view (`aaa-character-front2.jpg`) after
  close-up fixes (brim size/tilt/colour, shirt desaturation, specular kill).
- **Limits:** low-poly mesh model, featureless face, no skeletal rig/IK;
  idle facing follows camera yaw with damped turning.

### G. Performance/stability — UNVERIFIED on device
- No shader-compile or console errors in the final probe runs; instance
  budgets in `PERFORMANCE_REPORT.md`. Two stability bugs were found and fixed
  this cycle (see below). Headless fps under SwiftShader is meaningless and
  is not cited as evidence anywhere in these reports.

### H. Delivery/access — PARTIAL
- Web production build passes (tsc + Vite) and serves backend-free.
- GitHub Pages deploy still fails only at the deploy step: the repository
  Pages source must be enabled by a repo admin (Settings → Pages → Source:
  GitHub Actions) and the workflow re-run. Ops item, not a build break.
- Android APK is produced by CI (`web-<short-sha>` prerelease); on-device
  install and self-update tap-through remain unverified (see
  `DEVICE_TEST_REPORT.md`).

## Major defects found and fixed this cycle (each re-probed visually)

1. Globe rendered fully black twice (custom shader compile failure; fresnel
   shell occlusion) → shell removed, coloured globe + clouds verified.
2. Grass/fern/flower cards rendered as black shards (unlit backfaces, dark
   textures) → brighter textures, emissive-texture lift, partial terrain tilt.
3. Vegetation clustered in the SW quadrant and starved the spawn viewpoint
   (row-major cell scan + binding caps) → centre-out ordering, raised caps,
   distance-faded density. Showcase trees: 169 → 340 (performance tier).
4. Lake invisible from spawn (knoll occluded the sightline) → view corridor
   carved toward the lake + lake-facing arrival yaw at the showcase site.
5. `placeAt(plainObject)` poisoned player/camera to NaN forever (Babylon 8
   `Vector3.copyFrom` reads private `_x/_y/_z`; camera lerp could never
   recover) → public-field copy + finite guards + snap recovery.
6. Sky repaint threw `rgb(NaN,NaN,NaN)` into a canvas gradient and froze the
   ground view → CSS colour sanitising + render-loop try/catch.
7. Desert wore the green forest-floor tile and spawned green bushes → sand
   tile by patch class, dry-bush rule hardened, dry variant re-textured.
8. Pines in Hyderabad (tropical plateau profile) → latitude-gated species.
9. Portrait globe overfilled the frame; portrait HUD overlapped/truncated →
   aspect-fit radius, ellipsis/wrap CSS, controls dropped below two rows.
10. A geodesy "NaN guard" of mine changed golden-vector degenerate cases →
    reverted to the reference formula verbatim (83/83 tests green).

## Tests

- Vitest: **83/83** (incl. 13 showcase/biome tests and the 70-case solar
  golden vectors).
- `tsc --noEmit` clean; production build succeeds.
