# EARTH — Visual Quality Audit (M0 baseline)

Spec: `EARTH_VISUAL_QUALITY_UPGRADE_SPEC.md` (mandatory). This audit records the
**before** state at identical camera positions, from two evidence sources:

- **Real device** (user captures, build `1ba78f5` = current `main`):
  `docs/screenshots/user-device-Screenshot_2026-12-30-20-59-*.jpg`
- **Sandbox Chromium/SwiftShader probe** (same route for every QA round):
  `docs/screenshots/before-*.jpg` — globe wide/close, Hyderabad noon/night,
  character close-up/run, Everest, Sahara, Amazon, Pacific, mobile
  portrait/landscape.

Honesty note: sandbox FPS numbers are **not measurable to device standard**
(headless rAF pacing + asynchronous software rasterisation; a 20-frame
synchronous render loop measured 0.2 ms of CPU submission while rAF reported
~4 fps at 854×480 — neither figure represents GPU frame time). Performance
evidence for this upgrade is therefore mesh/triangle/draw-call budgets and
quality-tier design, clearly labelled as such (see `PERFORMANCE_REPORT.md`).
Nothing below claims physical-device testing beyond the user's own captures.

## Defect register (severity: C=critical, M=major, m=minor)

| ID | Defect | Sev | Evidence | Root cause (code) |
|----|--------|-----|----------|-------------------|
| D1 | **Floating dark artefacts**: dark grey smear-blobs hang in the sky over ocean anchors; character floats in void; no sea surface visible | C | device `…20-59-23-52…`; `before-pacific.jpg`; `before-character-closeup.jpg` (clouds solid dark grey against blue sky) | (a) Clouds anchored to seabed height: `anchorClouds(Vector3(0, groundH, 0))` with `groundH = -4000` mid-ocean → cloud group 3700 m under the sea surface, seen through alpha water as smears (`main.ts` `buildWorldAt`, `sky.ts`). (b) Cloud texture alpha is double-multiplied (premultiplied canvas upload × shader alpha) so puffs render at ~A² brightness — dark slate instead of white (`proceduralTextures.ts` cloud canvas alpha 0.10–0.26 build-up, `sky.ts` cloud materials). (c) Ocean patch seabed drops to pack depth-classes (-1000…-4000 m) while player effective ground is clamped to sea level → feet hover over a void (`terrainSampler.combineHeight`, `main.ts` `groundHeightAtENU`). (d) Water disc colour/fog at grazing angle ≈ sky colour → no readable surface line at the legs (`ground.ts` water material). |
| D2 | **Grey desaturated globe**: oceans grey-brown, land grey-white; no blue ocean, weak terminator modelling | M | device `…20-59-04-24…`; `before-globe-wide.jpg` | Natural Earth shaded-relief texture is inherently muted; `StandardMaterial` with no image-processing (no tonemapping/exposure/saturation), globe sun intensity clamped low (`globe.ts`, `main.ts` `updateGlobeSun`). No atmosphere rim. |
| D3 | **Placeholder hero character**: capsule torso/limbs, sphere head with clipping hair/cap spheres, brim disc reads as a blade, no hands/boots/backpack detail, no contact shadow | M | `before-character-closeup.jpg`, device `…20-59-33-04…` | Capsule-limb mannequin (`player.ts`). Materials flat colours; proportions oversized torso. |
| D4 | **Flat terrain / billiard-table ground**: Hyderabad plateau and Everest read as featureless sheets; hard patch-edge horizon line against sky | M | `before-hyderabad-noon.jpg`, `before-everest.jpg` | Relief shape frequencies (6 cells/°) are ~18 km wavelength vs 4.4 km patch → slope invisible locally (`terrainSampler.ts`); vertex colours low-contrast; no distance skirt — patch edge at 2.2–2.6 km meets dome with only ~14% fog (`ground.ts`, `environment.ts` fogD 0.00015). |
| D5 | **Low-poly vegetation**: lollipop/cone trees (displaced spheres/cones), foil-crumpled rocks, dark blocky grass cards, bright-green trees planted on barren brown slopes | M | `before-everest.jpg`, device `…20-59-33-04…`, `before-hyderabad-noon.jpg` (grass, rock right edge) | `vegetation.ts`: hash-of-normal displacement is blocky; trunk/canopy share one leaf material (bark texture exists but unused); grass texture lightness 36–64% renders near-black against lit terrain; tree pass has no slope limit. |
| D6 | **Weak/absent shadows**: no visible shadow under character or trees at noon | M | `before-hyderabad-noon.jpg`, device land shot | ShadowGenerator uses blur-exponential with `setDarkness(0.35)`, `blurKernel=8` — shadows washed out; no bias/normalBias tuning. (Casters *are* registered in `registerShadowCasters`; the vegetation `spawn(..., shadow)` flag itself is unused.) |
| D7 | **Night looks like overcast day**: terrain bright green at local midnight; stars not visible | M | `before-hyderabad-night.jpg` | Night palette `hemiI = 2.3` (needed before other fixes) + moonLight 1.35 → ambient wash (`environment.ts` STOPS). Star field present in dome canvas but not perceptible at capture res/exposure. |
| D8 | **HUD overlap on phones**: coordinates chip slides under UTC clock chip, text hidden ("38 m · veg…"); top bars collide in landscape | M | device `…20-59-33-04…`, `…20-59-23-52…` | `#groundTopRight` has no max-width/wrap; `#groundTopLeft` 62 vw + right block ~430 px overflow on ≤900 px widths (`style.css`). |
| D9 | **Flat sky**: uniform pale-blue dome, visible gradient band, hard horizon; clouds are flat dark ellipses (see D1b) | m | all ground shots | Dome gradient stops at 0.56/0.62 create a band (`sky.ts` `paintDome`); no horizon haze blend with terrain fog colour at patch edge. |
| D10 | **Grass tuft cut-offs**: quads sliced by terrain slope / floating bottom edges near camera | m | `before-hyderabad-noon.jpg` (bottom-centre tuft) | Grass placed at cell-centre height; on slopes quad corners hover/sink (`vegetation.ts` `refreshGrass`). |

## What is already sound (preserve)

- WGS84 correctness: globe geometry/texture/readouts agree (verified in prior
  milestones); sun direction on globe is the real terminator.
- Ground height is a pure function of lat/lon (patch rebuilds are seamless,
  vegetation is hash-placed in world cells — no swimming on recentre).
- Data honesty: pack base heights (flat land 0 m, ocean depth classes) are
  real pack data; procedural relief is labelled synthetic in-app. The visual
  upgrade must keep this separation (see `ASSET_CREDITS.md` + Data panel).
- Instanced vegetation with caps per quality tier; LRU tile cache; dual
  Pages/APK builds from one source.

## Milestone plan (spec M1–M7 → implementation order)

- **M1 (this commit cycle):** scene fundamentals — fix D1 at source (cloud
  anchor datum + cloud alpha/brightness, ocean seabed shelf + wading clamp,
  water readability), D6 shadow tuning, D8 HUD overlap, D2 quick exposure win.
- **M2:** PBR terrain (terrainSampler mid-frequency relief, slope/altitude
  colour rules, distance skirt ring, stronger detail bump, ACES on ground
  scene) — D4.
- **M3:** hero explorer rebuild (proportions, tapered limbs, joint spheres,
  boots/backpack/cap, cloth/skin PBR, contact shadow blob, animation polish)
  — D3.
- **M4:** vegetation library (multi-cluster canopies with 3D-noise
  displacement, separate bark material, pines with droop tiers, proper rocks,
  finer grass cards with slope planting, biome palettes, slope limits) — D5, D10.
- **M5:** sky/water/atmosphere (dome gradient + horizon haze, cloud rebuild
  with lit puffs + distance fade, PBR water with sun glint, globe atmosphere
  rim + saturation/exposure, night lighting rebalance + stars) — D2, D7, D9.
- **M6:** camera/UI polish (HUD responsive pass done in M1, camera collision
  smoothing, transitions) — D8 remainder.
- **M7:** quality tiers rebalanced to the new budgets, draw-call/triangle
  accounting, full five-round QA at identical cameras, docs, merge + APK.

Asset policy: no external downloads were possible or used from the sandbox
(egress restricted to npm/GitHub). All textures remain runtime-procedural
(original code, no licence encumbrance); any future bundled asset must be
added to `ASSET_CREDITS.md` with source/licence before use.
