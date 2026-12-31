# Performance Report

Date: 2026-12-30 · Branch: `arena/8dca3d7c-earth`

> **Evidence boundary:** all measurements below are from the sandbox
> (headless Chromium, SwiftShader software WebGL). Software-rasteriser frame
> rates (observed ~0.6–4 fps under probes) are **not** representative of any
> real GPU and are not cited as performance evidence. No physical-device
> frame-time data exists yet for this build; see `DEVICE_TEST_REPORT.md`.

## Budgets (quality presets, `web/src/main.ts`)

| Tier | Terrain segments | extentHalf | vegRadius | Tree cap | Grass cap (radius) |
| --- | --- | --- | --- | --- | --- |
| Performance | 128 | 1800 m | 260 m | 340 | 800 (55 m) |
| Balanced | 192 | 2200 m | 420 m | 700 | 1700 (78 m) |
| High | 288 | 2600 m | 600 m | 1200 | 2800 (98 m) |

Fern/flower/reed caps scale similarly (220/420/650, 160/300/450, 120/220/320).
Caps were raised this cycle (trees 200/430/760 → 340/700/1200) together with
centre-out ordering and distance-faded density, so the budget is spent near
the player rather than across the whole patch.

## Measured sandbox instance loads (thin instances, in-page dumps)

| Scene | Total instances | Notes |
| --- | --- | --- |
| Showcase (perf tier) | 1,588 | 340 trees (×2 trunk+canopy), 800 near-field cards, rocks/bushes/logs; 104 ground meshes (`diag49a`) |
| Tropical rainforest | 1,303 | 317 trees pre-density-raise |
| Alpine | 672 | rock-heavy |
| Hyderabad plateau | 710 | |
| Desert | 273 | cheapest biome |

Draw calls stay low by construction: each species/variant is one or two
thin-instanced meshes (trunk + canopy); near-field layers are single
instanced meshes each. Frustum culling applies per-mesh; shadow cascading
only renders casters inside the cascade frusta.

## Costs and risks

- **Rebuild cost:** descend/recenter rebuilds terrain patch + vegetation
  (sampler height/class calls per accepted candidate; hash-gated before the
  expensive gradient queries). Under SwiftShader probes a descend plus settle
  took seconds; on a real GPU/CPU this is expected to be far cheaper but is
  **unmeasured**.
- **Shadow pass:** trunk and canopy both cast (680 casters at perf showcase
  before culling). Shadow-map rendering on real GPUs is unverified in this
  environment (SwiftShader cannot produce shadow maps — see audit).
- **Textures:** fully procedural, small: 1024² forest floor + bump, 512²
  sand/snow, 256–512² bark/leaf/rock/grass/fern/flower/palm/water/cloud.
  No network texture fetches on the ground path.
- **Adaptive quality:** presets are selectable/persisted; there is **no**
  live FPS-driven governor yet — a known gap vs the mandate (listed in
  `FINAL_ACCEPTANCE_REPORT.md` as required device work).
- **Memory:** recentring disposes patch/vegetation meshes; no leak observed
  across repeated descents in probes (mesh counts stable per site:
  83–106). Long-session soak was not performed.

## Required before any release-quality claim

On-device frame-time/memory measurement per tier (target device class TBD),
shadow-pass cost check, and thermal soak. None of that evidence exists yet;
this report deliberately makes no fps claim.
