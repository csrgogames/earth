# EARTH — Visual QA Report (Upgrade M0–M7)

Date: 2026-12-30 · Branch: `arena/8dca3d7c-earth` · Spec: `EARTH_VISUAL_QUALITY_UPGRADE_SPEC.md`
Baseline audit: `VISUAL_QUALITY_AUDIT.md` (defects D1–D10)

## Method

All visual verification used the scripted probe `web/scripts/visual-probe.mjs`
(Playwright + headless Chromium, SwiftShader software GL) against the
production build at `/earth/`, with screenshots stored in `docs/screenshots/`.
Scenes: globe wide/close, Hyderabad noon/night, character close-up/run/jump/
land, Everest, Sahara, Amazon, Pacific, plus mobile portrait/landscape
viewports. Five QA rounds were run (below). Frame rates in this sandbox
(0.5–1.7 fps) reflect software rasterisation and are **not** performance
evidence — see `PERFORMANCE_REPORT.md`.

Known sandbox rendering limitations encountered during QA:

- **Shadow-map depth sampling returns fully-lit** under this SwiftShader
  renderer (details in §Shadow investigation). Shadow pools therefore do
  not appear in any sandbox screenshot despite a verified-correct setup.
- Emoji glyphs in HUD buttons render as tofu boxes (no emoji font in the
  sandbox image). On real devices the system emoji font applies.
- `readPixels` on float depth textures returns zeros; not used as evidence.

## Milestone verification

| Milestone | Change | Evidence |
|---|---|---|
| M0 | Audit + reproducible probe harness | `before-*` (12 baseline shots), `VISUAL_QUALITY_AUDIT.md` |
| M1 | Globe saturation/terminator, water orientation, seabed shelf, ACES, HUD wrap | `m1b-*`, `m1c-*` (identical cameras before/after) |
| M2 | Mid-frequency relief, PBR terrain + skirt, enriched vertex colours, fog, sun-azimuth convention fix (both layers, +3 unit tests) | `m2c-*`, `m2d-*`; azimuth readbacks at Hyderabad noon/morning/evening (179°/131°/243°) |
| M2b | Clouds via emissive path (diffuse path rendered ~5× dark), skirt seam repair | `m2b-*` |
| M3 | Procedural explorer character (jacket/collar/belt, rolled sleeves, hands, boots, cap, framed backpack), stride-matched gait, jump tuck→fall blend, landing dip | `m3-character-closeup.jpg`, `m3b-character-run/jump/land.jpg` |
| M4 | fbm-displaced canopies, bark-material trunks, 4-tier pines, lobed bushes, slope limits, slope-planted + jittered grass | `m4-*`, `m4b-*`, `m4c-amazon.jpg` (grass rows gone; Everest cliffs clear) |
| M5 | Sky rebalance (sun 1150→620 m, moon 430→250 m, clouds smaller/higher/softer), night palette (hemi 2.3→0.5, moonlight 1.35→0.85), water repeat 420→90 + bump removed, desert colour/grass | `m5-*`, `m5b-hyderabad-night.jpg`, `m5d-pacific.jpg`, `m5-evening.jpg` |
| M6 | Segment-aware camera terrain collision (8-step segment sampling + truncation), boosted smoothing while truncated | `m6-everest-lowcamera.jpg`; orbit-sweep clearance ≥ 0.5 m at 8 yaw angles; `m6-hyderabad-noon.jpg` unchanged framing |
| M7 | Capability-aware quality-tier defaults (+unit tests), full probe round, full e2e suite, reports | `qa1-*` (14 shots), `qa2-everest.jpg`; e2e 11 passed / 1 skipped |

## Post-M7 addition: in-app self-update (2026-12-30)

Native launches now check GitHub releases at boot (newest `web-<sha>`
prerelease with an APK asset vs the baked `__BUILD_SHA__`). When a
newer build exists, a dismissible banner — "New version available
(web-…) [Update] [×]" — appears top-centre in both modes
(`docs/screenshots/upd-banner-*.jpg`). Tapping **Update** calls the
native `ApkUpdater` Capacitor plugin (`web/android`), which downloads
the APK with progress events and fires the system installer intent —
no manual browser download. First use on Android 8+ routes through
the "allow install unknown apps" grant screen; the banner explains
and offers a retry. Dev builds and web builds never prompt (web
fallback opens the direct APK URL). Check logic is unit-tested
(`web/tests/updates.test.ts`); the native download/install path
requires on-device confirmation (no Android SDK in the sandbox) —
first-run flow to verify: update prompt → download % → install →
app reopens on the new build, and no prompt when already current.

Tests: `tsc --noEmit` clean; Vitest 61/61 (7 files, incl.
`tests/controls.test.ts` tier-default tests and `tests/updates.test.ts`
self-update tests); Playwright e2e 11 passed,
1 skipped (desktop-project mobile-viewport test, mobile-only by design),
covering globe render, drag/select, panels, ground exploration on foot,
and desert/ocean descents on desktop + mobile projects.

## QA rounds

1. **R1 — Baseline (M0):** 12 `before-*` shots + user device captures;
   defects D1–D10 catalogued in the audit.
2. **R2 — M1:** globe/terrain/water/HUD fixes verified at identical
   cameras (`m1b-*` vs `before-*`).
3. **R3 — M2/M2b:** terrain PBR, azimuth fix (found via live readbacks:
   noon azimuth read 0.8° instead of ~179°), cloud brightening; skirt
   seam found and repaired. Shadow absence first isolated here.
4. **R4 — M3/M4:** character rebuild and vegetation pass; grass lat/lon
   rowing found in `m4-amazon` and fixed with per-cell jitter (`m4c-*`).
5. **R5 — M5/M6/M7:** night/water/sky fixes, camera collision, full
   14-scene probe (`qa1-*`) incl. mobile viewports; Everest barren-slope
   grass thinned (`qa2-everest.jpg`).

## Shadow investigation (open — device verification required)

Character/tree shadow pools do not appear in the sandbox renderer.
Exhaustive diagnostics (diag28–34, deleted after use; key numbers in git
history of `main.ts` comments) exonerated, in turn: PCF/blur-exponential/
none filtering, bias and normalBias (0 / 0.03 / 0.4), darkness 0.15–1.0,
fixed frustum (±110 m), auto-extents on/off, plain vs
`CascadedShadowGenerator`, λ=0 + stabilisation, explicit cascade depth
bounds, clone-assigned light vectors, shadow-pass culling/drawing
(138/138 draws), casters bounding box (correct ±330 m world union),
cascade transforms (torso inside cascade 0; ground correctly behind
torso), material defines (SHADOWCSM/PCF present), and a giant 45× test
caster registered at runtime under darkness 0.9 (still no pool).
Conclusion: the sandbox SwiftShader depth-compare sampling path returns
fully-lit regardless of configuration. The shipped setup follows Babylon
defaults (3 cascades, λ=0.85, autoCalcDepthBounds, PCF, darkness 0.45).

**Device check (5 min):** open the deployed app or APK on any physical
phone/desktop GPU, descend anywhere at local noon, look at the
character's feet in third person — a soft shadow pool offset opposite
the sun confirms shadows work on real GPUs. If absent there too, the
next suspects are (a) cascade depth bounds interacting with the 9000 m
camera far plane (`setMinMaxDistance` / explicit `shadowMaxZ` on the
generator) and (b) `autoCalcDepthBounds=false` with frustum-slice
extents as primary. Do not re-run filtering/frustum variants — all were
exonerated here.

## Remaining known visual defects (backlog, not blockers)

1. **Globe night side is very dark.** The app starts at real UTC; when
   the initial hemisphere is the night side, continents are barely
   visible (astronomically correct, `qa1-globe-wide.jpg` at 18:37 UTC).
   Future: baked city-lights texture or slight night-side lift.
2. **Everest terrain banding.** Snow/rock vertex-colour zones band
   harshly on grey slopes (`qa2-everest.jpg`). Needs softer elevation
   blending/noise breakup in `ground.ts` colour rules.
3. **Sahara mutedness.** Sampler land-cover class at (23°N, 10°E)
   differs from the HUD biome label, so desert colour rules don't
   apply there; scene reads grey-olive scrub rather than sand
   (`m5e-sahara.jpg`). Class-mapping audit needed.
4. **Vegetation is stylised-procedural, not realistic.** Canopies are
   fbm-lumpy balls; grass is crossed alpha cards. Consistent with the
   no-external-assets constraint, but silhouettes remain simple at
   close range.
5. **Clouds are single billboards** — soft now, but no volumetric
   structure; sun disc size could not be verified against the horizon
   in-sandbox (twilight shots show correct glow/palette).
6. **Relief remains labelled-synthetic** (z4 terrain pack is flat at
   si
...[truncated 1206 chars]