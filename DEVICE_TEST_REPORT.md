# Device Test Report

Date: 2026-12-30 · Branch: `arena/8dca3d7c-earth`

## What was actually tested

| Dimension | Tested | Detail |
| --- | --- | --- |
| Browser/engine | ✅ sandbox Chromium (Playwright) | SwiftShader software WebGL (`--use-gl=angle --use-angle=swiftshader`); Chromium binary in sandbox |
| Build | ✅ production Vite build | served at `http://127.0.0.1:4173/earth/` (backend-free static) |
| Viewports | ✅ 1280×800, ✅ 390×844 portrait | portrait globe fit + HUD layout re-probed after fixes (`aaa-portrait.jpg`, `aaa-portrait-ground.jpg`) |
| Input | ✅ synthetic (debug handle + control fields) | `__earth.descendTo`, camera yaw/elevation/distance sets, `placeAt` teleports; keyboard/mouse paths exercised in earlier milestones |
| Shader/console errors | ✅ none in final probes | after fixing a canvas-gradient NaN throw and adding a render-loop guard |
| Unit tests | ✅ 83/83 Vitest | incl. solar golden vectors and biome/showcase tests |

Probe scripts (`diag41`–`diag52`) were removed after use; screenshots remain
in `docs/screenshots/aaa-*.jpg`. The `__earth` debug handle used for probes
ships in the app (used by `web/scripts/visual-probe.mjs` QA tooling).

## Explicitly NOT tested (do not infer)

- **Physical Android/iOS device** — no install, launch, touch, or thermal
  testing has been performed on hardware in this cycle.
- **Real-GPU shadow rendering** — SwiftShader cannot render shadow maps
  (proven by a giant-caster experiment in the pre-reconstruction shadow
  investigation). Cascaded shadows are retained in code; whether they appear
  correctly on device GPUs is **unknown**.
- **Touch controls** — drag-look works via pointer events (mouse-verified);
  a recognisable mobile joystick/action set is **not implemented** in this
  cycle and remains required work (mandate category F/H).
- **APK install + in-app self-update tap-through on device** — CI builds the
  APK (`web-<sha>` releases) and the update flow was route-intercept-tested
  in the browser in an earlier milestone; the native install prompt and
  unknown-sources routing on a real device are unverified.
- **Safari/WebKit and Firefox** — untested.
- **GitHub Pages live URL** — deploy workflow builds successfully but the
  Pages source setting is not yet enabled by a repo admin, so the hosted URL
  is not verified live.

## Known environment artefacts (not app defects)

- Shadow absence in every sandbox screenshot (SwiftShader limitation).
- 0.6–4 fps in probes (software rasteriser) — not device performance data.
- Occasional screenshot stalls at portrait viewport (worked around with
  longer capture timeouts).
