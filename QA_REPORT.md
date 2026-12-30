# QA report

**EARTH — Phase 1**

**Status: NOT VERIFIED.**

No build has been produced, nothing has been installed, and nothing has
been run on a device.  This report records the results that exist and
states plainly which results do not.

Report date: 2026-12-29
Commit: the current `arena/814d19e8-earth` head containing this report
Version: 0.1.0 (unreleased)
Build type: none — no APK exists

---

## 1. The summary

| Area | Result |
|---|---|
| The offline geospatial pipeline | **Pass** — 178 tests passed |
| The reference vectors | **Pass** — the C# and the Python agree on the committed vectors |
| The lunar phase catalogue | **Pass** — 30 of 30 phase instants within 0.80 minutes |
| The terrain pack seams | **Pass** — 0.0 m on every sampled neighbour pair |
| The data orientation | **Pass** — the ocean and the land are where they belong |
| The Unity compilation | **Pass in CI** — Unity 6000.0.40f1 compiles the project; run `52623088243` |
| The EditMode and PlayMode tests | **Pass in CI** — both suites green under the GameCI CLI (run `52623088243`) |
| The APK build | **Pass in CI** — arm64 APK built and published (run `52681023662`), debug-signed because no release keystore secret is configured yet |
| The install and the launch | **Not run** |
| The rendering | **Not run** — there is no screenshot of EARTH |
| The performance | **Not run** — no frame-rate or memory measurement exists |
| The updater end to end | **Not run** |
| The device exploration | **Not run** |

## 2. The automated results

### 2.1 The geospatial suite

```
$ python -m pytest Tests/Geospatial -q
178 passed, 18 warnings in 1.07s
```

The 18 warnings are rasterio's `PendingDeprecationWarning` about the
`Affine` matrix multiplication operator and one `RuntimeWarning` about the
mean of an empty slice in the nearest-valid fill.  None of them affects a
result.

The suite covers the geodesy, the lunar series, the tiling scheme, the
quantized-mesh codec, the raster I/O, the manifest schema, the vector
rasteriser, the terrain, imagery, hydrology and land-cover packs, the
command line interface, and the raster orientation.

### 2.2 The cross-language reference vectors

```
$ python Tools/generate_golden_vectors.py --check
OK: Assets/Geospatial/Tests/EditMode/GeospatialGoldenVectors.json matches
the reference implementation
```

The vectors were generated with the Python pipeline, which is the reference
implementation, and they cover the ECEF conversions, the local tangent
frame, the haversine distance, the initial bearing, the destination point,
the solar position, the lunar position and the tiling.

**The C# side has never consumed them.**  The EditMode suite
(`Assets/Geospatial/Tests/EditMode/EarthGeodesyGoldenTests.cs`) is written
against them but has never run.

### 2.3 The lunar phase catalogue

```
$ python Tools/validate_lunar_phases.py
worst absolute error: 0.80 minutes over 30 published phase instants
PASS: every published phase instant is reproduced within budget
```

The reference times are the canonical NASA-derived catalogue published by
Fred Espenak.  The implementation reproduces all thirty 2023–2024 phase
instants, and it reproduces Meeus's worked example 47.a exactly:
λ = 133.162655°, β = −3.229126°, Δ = 368409.7 km.

### 2.4 The terrain seams

```
$ python -m earthpy.cli verify-pack --directory ../data/pack/terrain \
      --levels 0-4 --max-edge-difference 0.05
```

Every level reports a maximum difference of **0.0 m** on both the
horizontal and the vertical neighbours.

### 2.5 The geographic correctness of the packs

The pipeline had a vertical-orientation defect that put the ocean where
the Sahara should be.  It was found by checking the shipped packs against
real geography rather than against themselves, and it is fixed.  The
regression test is `Tests/Geospatial/test_orientation.py`, which asserts
that the Pacific, the Arctic Ocean and the South Atlantic are below sea
level and that the Sahara, the Amazon, Siberia and the Antarctic landmass
are at or above it, straight out of the shipped tiles.

The land-cover pack is now stored north-up, which is what the Unity sampler
assumes.  The regression test
`Tests/Geospatial/test_landcover.py::test_the_raster_is_north_up` pins
that orientation.

### 2.6 The repository

```
$ python Tools/validate_repository.py
the repository validation passed

$ python Tools/check_csharp.py
the C# static check passed (31 files, 72 types, 8 namespaces)

$ python Tools/check_csharp_syntax.py
the C# syntax check passed (31 files)

$ python Tools/check_csharp_members.py
the C# member check passed (31 files, 72 types)

$ python Tools/check_csharp_usings.py
the C# using and assembly check passed (31 files)
```

None of these checks is a compiler.  Together they catch the errors that a
compiler would catch first, which is worth having in an environment with no
editor:

| Check | What it parses | What it found |
|---|---|---|
| `check_csharp.py` | The source as text | Unbalanced brackets, undeclared project types, undeclared members, unknown namespaces |
| `check_csharp_syntax.py` | The source with the real tree-sitter C# grammar | Syntax errors, with the line of the offending node |
| `check_csharp_members.py` | The tree-sitter syntax tree | Member accesses on a project type that does not declare them, including the `?.` form |
| `check_csharp_usings.py` | The tree-sitter syntax tree and the assembly definitions | A type used by its simple name without the namespace that declares it, and an assembly that uses a type from an assembly it does not reference |

They found and fixed real errors that would have stopped the first Unity
compilation:

* the vegetation system referenced `EarthWeatherModel.WeatherSample`, which
  is not a nested type;
* the scene builder used `EarthUpdateManager`, `EarthWeatherSystem`,
  `PlayerCharacterController` and `ThirdPersonCameraRig` without importing
  the namespaces that declare them;
* the weather system used `EarthSkySystem` without importing `EARTH.Weather`;
* the UI assembly used `EarthUpdateManager` and `EarthUpdateState` without
  referencing the `EARTH.Update` assembly.

Each check was verified against a deliberately broken copy of the source
before the copy was reverted, and `Tests/Geospatial/test_csharp_checkers.py`
now keeps those known-good and known-bad cases in the suite.

### 2.7 The floating origin

The rebase of the floating origin was wrong: `EarthOrigin.Rebase` moved the
origin object instead of the world, so the geographic position of the player
jumped by the rebase distance every time it happened.  The frame origin now
stays at the Unity world origin, the frame is re-anchored at the player's
snapped geographic position, and the objects that hold a world position
recompute it from their authoritative geographic position.

The behaviour is pinned by two PlayMode tests and was checked numerically
against the Python reference implementation before the tests were written:

| Quantity | Value |
|---|---|
| The world position of the character before the rebase | 100 134.8 m from the Unity origin |
| The world position of the character after the rebase | 101.7 m from the Unity origin |
| The geographic position after the round trip | 0.5°, 0.75°, 100.0 m — unchanged |

The PlayMode tests have still never run; the numbers above come from the
Python reference implementation of the same formulae.

### 2.8 The GitHub CI evidence

Run `52623088243` on this branch produced (see also `52681023652` on HEAD):

| Job | Result |
|---|---|
| Repository hygiene | **Pass** — repository validation, all C# static checks and manifest validation |
| Geospatial pipeline | **Pass** — 178 tests, golden vectors, lunar catalogue, staged archive, terrain seams |
| Unity compile and tests | **Pass** — EditMode and PlayMode suites green under Unity 6000.0.40f1 via the GameCI CLI |
| Android build | **Pass** (run `52681023662`) — arm64 APK, `release-manifest.json` and `SHA256SUMS.txt` published; debug-signed until a release keystore secret is configured |

## 3. The data

| Pack | Contents | Size |
|---|---|---|
| Terrain | 682 quantized-mesh tiles over levels 0–4 | 1,238,370 bytes |
| Imagery | 682 JPEG tiles over levels 0–4 | 4,966,489 bytes |
| Hydrology | 846 gzip tiles over levels 0–5 | 14,783,284 bytes |
| Land cover | The class raster, the runtime PNG and the provenance JSON | 66,416 bytes |
| **Staged archive** | All of the above plus the dataset manifest | **20,500,880 bytes** |

The dataset manifest records 8 datasets: 2 ingested and 6 explicitly
`not_ingested` with the reason.  The 6 include every authoritative
elevation source, so **the terrain does not contain real mountains yet**.

## 4. The device tests

None were run.  The environment has no Android device, no Unity editor,
no Android SDK and no GPU.

The full checklist is in [`Documentation/QA_TEST_PLAN.md`](Documentation/QA_TEST_PLAN.md);
every row in it is marked "not run".

## 5. The performance

There is no frame-rate measurement, no memory measurement, no battery
measurement and no thermal measurement.  The debug overlay that would
produce them exists
(`Assets/Geospatial/Runtime/EarthDebugOverlay.cs`) but has never run.

## 6. The screenshots

There are none.  No image of EARTH has ever been rendered.

## 7. The known issues

| # | Issue | Severity | Notes |
|---|---|---|---|
| 1 | ~~The C# has never been compiled~~ | **Resolved (2026-12-29)** | Unity 6000.0.40f1 compiles the project in CI and both test suites pass (run `52623088243`).  Getting there took: removing the unresolvable `com.unity.collab-proxy` package, fixing a batch of Unity 6 API/type mismatches (URP shadow resolution, `BuildStepMessage`, object destruction, dropdown clearing), modelling the golden-vector tolerances as a nested class for `JsonUtility`, and fixing a C# negative-modulo bug in the solar position.  The earlier static-review fixes (imports, URP camera data, gzip decoder, origin rebase, updater cursor/intent) are in the commit history. |
| 2 | There is no measured global DEM | **Blocker for visual quality** | The land is flat at 0 m.  Six authoritative sources are recorded as not ingested. |
| 3 | The land cover is a 0.25° region classification | Major | ESA WorldCover is the intended 10 m source. |
| 4 | The weather is climatology, not a forecast | Major | The interface says so. |
| 5 | The bathymetry is a depth-class layer | Moderate | Real classes, not a measured grid. |
| 6 | The updater has never run end to end | Major | The code is written and the manifest validation is strict, but no release has existed to update from. |
| 7 | The release signing key does not exist | **Blocker for release** | The owner must generate it and back it up in two places. |
| 8 | The scene is generated, not hand-authored | Informational | `EarthSceneBuilder` builds it from code so that it stays reviewable. |
| 9 | The terrain shader is a plain material | Moderate | There is no triplanar or slope-based blending yet. |
| 11 | The updater's install step is untested | Major | The download goes through Android's download provider so that the installer receives a readable `content://` URI; the `file://` form is refused from Android 7.0.  The path has never been run. |
| 12 | First device install attempt failed (2026-12-30) | Major | The owner could not install the CI test APK and saw no EARTH icon.  Contributing factors found: the APK was inside a workflow-artifact zip (unfriendly on mobile) and no app icon was configured (Unity default).  Fixes: a committed globe icon applied by the build script, and the `main` build now publishes the APK as the `main-test` prerelease for direct download.  Awaiting confirmation of a successful install on device. |
| 13 | Installed but absent from the launcher (2026-12-30) | **Major** | The `main-test` APK installed, but no home-screen/app-drawer entry appeared; Settings → Apps showed the app with Uninstall only and no Open button — the signature of a package with no resolvable `MAIN`/`LAUNCHER` activity.  Fix: the launcher activity is now declared explicitly in `Assets/Plugins/Android/AndroidManifest.xml` (the icon remains Unity's generated `@mipmap/app_icon` from PlayerSettings — `Assets/Plugins/Android/res` is obsolete and refused by Unity 6), and `EarthBuildScript.VerifyApk` now fails the build unless `aapt dump badging` reports a launchable activity.  Follow-up: build `3acc3d0` installed on a realme GT 6T (ColorOS 17) with the globe icon and label resolving in App info, yet still no drawer entry — so the entry is absent or disabled in the merged manifest, or the aapt check never ran in the container (SDK not found was a silent skip).  Note: ColorOS/AOSP App info has no "Open" button for any app, so its absence is not evidence.  `VerifyApk` now also searches the editor-bundled SDK, hard-fails when build-tools/aapt are missing, dumps the merged-manifest application/activity windows, and fails on a disabled component; the workflow surfaces those lines as run annotations.  **Root cause found in that evidence:** the merged manifest's `UnityPlayerActivity` carries `android:enabled="false"` despite the MAIN/LAUNCHER intent-filter, and a library `tools:replace` does not override the generated manifest — the package is installed but its only launcher component is disabled.  (The earlier check never ran at all: no SDK env in the container was a silent skip.)  Fix: an enabled `activity-alias` (`com.csrgo.earth.LauncherActivity`) targeting the player activity, with the verifier now requiring *some* enabled MAIN/LAUNCHER component.  **Confirmed on device (2026-12-30):** the icon shows in the drawer and the app launches. |
| 14 | Instant close on launch (2026-12-30) | **Major** | After the launcher fix, tapping EARTH opens and closes immediately on the realme GT 6T.  Managed startup paths are guarded, so the suspects are native: Vulkan-first graphics init (now OpenGL ES 3 first) and 16 KB page-size native-library alignment on Android 15+ devices (now requested in `ConfigurePlayerSettings`).  `EarthCrashReporter` writes a startup marker plus every Unity error/exception to `earth-crash.log` in app storage, and `CreateLit` no longer throws on a missing shader.  Awaiting device confirmation; if it still closes, the crash log (present-with-error vs marker-only vs absent) separates managed exception, graphics-init death and native-load death.  The ES3-first build still closed instantly, which fits launching from the alias into the *disabled* player activity (present since the alias build) more than a graphics fault.  Next hypothesis: Unity 6's disabled-activity + alias pattern belongs to its splash machinery, and our explicit activity declaration may interfere with Unity's generation during merging.  Both are now removed/disabled (explicit activity dropped, `SplashScreen.show=false` requested by reflection), and `VerifyApk` logs one compact line per component before the verbose windows.  The resulting summaries proved Unity puts **no activity element at all** into the merged manifest unless this file declares one (it enriches a declared activity from its template, stamping `enabled="false"`), and its template pairs that activity with a same-name enabled alias.  The manifest now declares that exact pair (activity + same-name alias, both with MAIN/LAUNCHER).  On device the icon shows and tapping rotates to landscape then closes instantly — the activity starts, so the death is in native initialization.  Next evidence round: `VerifyApk` logs every shipped `.so` with its ELF LOAD-segment alignment (16 KB-page devices kill 4 KB-aligned libraries before managed code runs, which would also leave the crash log empty), the page-size reflection search now sweeps all `PlayerSettings` nested types by name pattern, and Vulkan is removed from the graphics list entirely (OpenGL ES 3 only) to eliminate graphics-API selection as a variable. |
| 10 | The hydrology is rendered as geometry, not as a water surface with a bathymetric depth fade | Minor | The data is real and correct; the presentation is basic. |

## 8. The conclusion

Phase 1 is **NOT COMPLETE**.

The acceptance criteria in the project prompt are itemised in
[`BUILD_STATUS.md`](BUILD_STATUS.md).  Of the twenty-six criteria, the
following are demonstrably working:

* Land-cover-driven natural biomes — the class raster is real, the
  vegetation rules are data-driven and deterministic, but the renderer has
  never been seen.
* Realistic coastlines and islands to the available dataset accuracy — the
  coastline data is real and the land mask is real, but it has not been
  rendered.
* Real global bathymetry base at its true source resolution — **no**; the
  bathymetry is a depth-class layer, not a measured grid.
* Real global land elevation base — **no**; there is no measured DEM.
* Automated geospatial tests pass — **yes**.

Everything that needs the Unity editor, a GPU, an APK or a device is
unverified.  The remaining criteria are listed as incomplete in
`BUILD_STATUS.md`, and the device checklist in
`Documentation/QA_TEST_PLAN.md` is entirely unexecuted.

Nothing in this repository claims otherwise.
