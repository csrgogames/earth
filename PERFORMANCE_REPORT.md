# EARTH — Performance Report (Upgrade M0–M7)

Date: 2026-12-30 · Branch: `arena/8dca3d7c-earth`

## Measurement caveat

All sandbox rendering used SwiftShader (software GL) at 0.5–1.7 fps.
Those numbers measure the sandbox CPU rasteriser, **not** the app, and
are not cited as performance evidence anywhere below. Budgets are stated
as scene-complexity numbers (instances, triangles, textures) that can be
checked against any tier's caps, plus the on-device profiling steps in
the follow-ups.

## Quality tiers (shipped budgets)

Defaults are capability-aware (`web/src/player/controls.ts`):
touch devices and weak hardware (≤4 cores or ≤3 GB reported memory)
start **Low**; strong desktops (≥8 cores, ≥6 GB) start **High**;
everything else **Medium**. Users can override in Settings (persisted);
changing tier re-applies pixel ratio, rebuilds the shadow generator and
respawns vegetation/terrain at the new budget.

| Budget | Low | Medium | High |
|---|---|---|---|
| Pixel ratio cap | 1.0 | 1.5 | 2.0 |
| Terrain segments (grid) | 112 | 160 | 224 |
| Terrain extent half-size | 1800 m | 2200 m | 2600 m |
| Vegetation radius | 210 m | 330 m | 470 m |
| Tree cap | 200 | 430 | 720 |
| Rock cap | 140 | 240 | 380 |
| Bush cap | 180 | 330 | 540 |
| Grass radius / cap | 55 m / 800 | 78 m / 1700 | 98 m / 2800 |
| Shadows | off | on, 1024² cascades | on, 2048² cascades |

## Draw calls & geometry (ground scene, steady state)

- Terrain patch + skirt + water disc: 3 draws. Terrain triangles:
  segments²×2 ≈ 25k (Low) / 51k (Med) / 100k (High).
- Vegetation is thin-instanced: broadleaf canopy+trunk, pine
  canopy+trunk, rocks A/B, bushes, grass = **8 draws** regardless of
  instance count. Worst-case vertex load is instance-capped:
  High 720 trees × ~1.8k tris (canopy balls at 15 segments) ≈ 1.3M
  tris if the cap is saturated in dense forest; typical
  plateau/desert scenes use a small fraction. This is the main
  High-tier GPU risk on integrated graphics — Medium halves it.
- Player: ~45 small meshes (1 draw each, no instancing) — negligible
  triangles, ~45 draws. Could be merged per-material later if draw
  calls matter on low-end devices.
- Sky: dome + sun + moon + N clouds (billboards; count by tier in
  `main.ts` SkyRig construction). Dome repaints only when solar
  altitude moves > 0.45° or star bucket changes.
- Shadow pass (Medium/High): casters (~23 registered meshes incl.
  instanced vegetation) rendered into 3 cascade maps — instanced
  casters cost one draw per mesh per cascade.

Total steady-state ≈ 60–65 draws + shadow pass. No per-frame
allocations in hot loops beyond small Vector3 temporaries in the
camera rig (segment collision adds ≤ 8 terrain-height samples/frame,
each ~6 `groundHeightAt` evals — pure functions, no I/O).

## Textures & memory

- All textures are runtime-generated canvases (≤512²), created once at
  boot; no texture streaming. Globe imagery/terrain data packs are
  fetched/cached by the existing tile pipeline (unchanged by M0–M7).
- Shadow memory is the largest GPU allocation: cascaded depth
  textures ≈ 3 × size² × 4 B → Medium ≈ 12.6 MB, High ≈ 50 MB.
  High tier is therefore desktop-class by design (and only auto-selected
  on strong hardware). Low tier disables shadows entirely.
- App bundle (`dist/`): Babylon chunk 5.94 MB (gzip 1.30 MB) +
  app 94 KB + CSS 8 KB, served with manual chunk splitting; data packs
  (≈26 MB) are separate. The Android APK (Capacitor shell + web bundle)
  measured 26.9 MB in CI before this upgrade series; M0–M7 added no
  binary assets (all art is procedural code), so size is essentially
  unchanged — verify on the post-merge APK run.

## Frame-time behaviour in recentring

- Patch recentring triggers at 650 m from anchor; vegetation respawn
  is synchronous (thin-instance matrix rebuild, capped counts) — a
  visible hitch of a few frames is possible on Low devices when
  crossing the threshold, mitigated by caps. Grass refresh is
  trigger-based (player moved >25 m from grass centre) and capped.
- Water/sky/cloud updates are O(clouds) per frame with no allocation
  beyond small colour clones.

## Follow-ups (device profiling, not done in sandbox)

1. Profile on a mid-range Android (e.g. Pixel 6a / Galaxy A54 class)
   with Chrome tracing: confirm Medium holds 60 fps in Amazon-density
   vegetation; drop High tree cap if sustained > 22 ms frames.
2. Consider merging player meshes by material (~45 → ~8 draws) if
   Low-tier draw calls show up in traces.
3. Consider capping High shadow map at 1024² on ≤6 GB devices
   (50 MB depth allocation is the single largest GPU memory item).
4. Revisit synchronous vegetation respawn hitch with chunked/async
   spawn if recentring stutter is visible on device.
