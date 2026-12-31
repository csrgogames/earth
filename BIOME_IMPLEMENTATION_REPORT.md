# Biome Implementation Report

Date: 2026-12-30 · Branch: `arena/8dca3d7c-earth`

## Architecture

Biome identity is generated, not hand-placed per location:

- `web/src/scene/biome.ts` — pure `biomeProfileAt(class, lat, altitude,
  moisture)` returning species weights + understory multipliers (fern,
  flower, log, dry-bush chance), plus `moistureAt` (fbm field, seed 4711,
  shared with ground vertex patchiness). Latitude bands: tropical < 23.5°,
  boreal ≥ 55° or > 2000 m; altitude overrides: thinned pine 2200–2700 m,
  bare above 2700 m.
- `web/src/scene/vegetation.ts` — placement: deterministic hashed cells
  (per-cell hash ⇒ stable world, order-independent acceptance), **centre-out
  ordering** so instance caps fill nearest the anchor first, distance-faded
  tree density (full ≤ 200 m → 0.22 beyond 900 m), slope limits per species
  (18 m-baseline gradient), spawn-pad clearings (12 m trees, 8 m logs).
- Density tables per land-cover class for trees/bushes/grass/rocks; near-field
  layers (grass/ferns/flowers/reeds) refresh around the player within the
  quality-tier radius and sway in wind (CPU matrix updates ~12 Hz).

Species are five procedural archetypes (limb-built trunks, displaced canopies,
canvas PBR-style detail): **oak** (generic temperate broadleaf), **birch**,
**pine** (conifer tiers; also serves boreal/alpine), **palm** (frond cards),
**acacia** (umbrella savanna). All textures are generated in-engine; no
external assets (licence-clean).

## Per-biome behaviour (probe-verified instance counts)

Counts are thin-instance totals from in-page dumps during `diag49b`/`diag50`
(performance/medium tier unless noted); final frames in `docs/screenshots/`.

| Biome (probe site) | Profile | Verified content |
| --- | --- | --- |
| Temperate forest (showcase 48.28N 8.23E) | oak .5 / birch .28 / pine .22, fern .55 | 340 trees (165 oak, 96 birch, 79 pine), 210 ferns, 430 grass, 160 flowers, 29 logs, rocks (`aaa-showcase-lake.jpg`) |
| Tropical rainforest (−2.9, −60) | lush tropics: oak .5 / palm .38 / birch .12, treeMul 1.25, fern .6 | 317 trees (158 oak, 118 palm, 41 birch), 150 ferns at Lowland density 0.62; density raised to 0.8 after (`aaa-tropical.jpg`) |
| Desert (24.9N 10.2E) | treeMul 0.12, dryBush 1 | 0 trees, 154 dry bushes, 0 green bushes, 35 grass, 26 flowers, rocks; sand detail tile (`aaa-desert.jpg`) |
| Alpine (45.83N 6.86E, 882 m) | pine .55 / oak .4 (`h<1800`) | 92 trees (47 pine, 42 oak, 3 birch), 140 rocks, 79 ferns/flowers (`aaa-alpine.jpg`) |
| Savanna/hyderabad plateau (17.38N 78.48E) | tropical plateau: acacia .45 / oak .4 / palm .15, treeMul .45, dryBush .55 | 44 trees (21 acacia, 20 oak, 3 palm), **0 pines**, 85 bushes (60 dry), 400 grass (`aaa-hyderabad.jpg`) |

## Showcase site engineering (48.28N, 8.23E)

`web/src/geo/terrainSampler.ts`: within a 1.6 km box the sampler blends the
charted+relief height toward an elliptical lake bowl (centre +150 m E,
+215 m N; floor −2.5 m) and a meandering river channel (floor −1.5 m), then a
**view corridor** falling from the spawn pad (51.9 m) toward the lake below
the first-paint sightline, then a flattened spawn knoll. Invariants
unit-tested (`tests/showcaseBiome.test.ts`): anchor dry, lake/river
submerged, corridor carved, far-field shaping null, charted deep floors never
raised.

## Known gaps vs the mandate's biome list

- **Mediterranean** has no dedicated profile (covered by temperate/plateau
  mixes) — incomplete.
- **Boreal** uses the pine archetype (no spruce/larch distinction).
- **Wetlands** rely on reeds + Wetland-class profiles, no dedicated marsh
  vegetation set.
- Tropical foreground within ~20 m of spawn can read as a clearing (spawn
  clearing + hash variance); density was raised during this cycle to narrow
  the effect.
- Canopy fidelity ceiling: displaced-sphere low-poly canopies; biome identity
  is carried by species mix/density/understory, not foliage micro-detail.
