# Build status

**Phase 1: NOT COMPLETE.**

This file records what is verified, what is incomplete, what is blocked and
what happens next.  It is updated as work proceeds; nothing here is a plan
presented as a result.

Last updated: 2026-12-29.

---

## Verified

These claims are backed by output that was produced in this repository.

| Item | Evidence |
|---|---|
| The Python geospatial suite passes | `python -m pytest Tests/Geospatial -q` → **178 passed, 18 warnings** |
| The lunar position matches Meeus exactly | `Tools/validate_lunar_phases.py` reproduces all 30 canonical 2023–2024 phase instants within **0.80 minutes**; the worked example 47.a reproduces λ = 133.162655°, β = −3.229126°, Δ = 368409.7 km exactly |
| The C# and Python geodesy agree | `Tools/generate_golden_vectors.py --check` passes against the committed `Assets/Geospatial/Tests/EditMode/GeospatialGoldenVectors.json` |
| The terrain pack is seamless | 682 tiles over levels 0–4; the sampled neighbour seams differ by **0.0 m** |
| The imagery pack is complete | 682 optimised 256×256 JPEG tiles, 4,675,005 bytes, from the real Natural Earth shaded relief |
| The hydrology pack is complete | 846 gzip-compressed tiles over levels 0–5, 14,642,696 encoded bytes, from the real Natural Earth rivers and lakes |
| The land-cover pack is real data | 1,440×720 classes at 0.25° from Natural Earth 1:10m geography regions |
| The dataset manifest is honest | `data/manifest.json` validates with 8 datasets: 2 ingested and **6 explicitly marked `not_ingested`** with the reason recorded |
| The repository layout is valid | `python Tools/validate_repository.py` passes |
| The C# is statically consistent | `python Tools/check_csharp.py` passes: the brackets balance, every project type and member is declared, and every namespace exists |
| The C# parses | `python Tools/check_csharp_syntax.py` parses all 31 files with the real tree-sitter C# grammar |
| The C# member accesses resolve | `python Tools/check_csharp_members.py` checks every member access against the declared members, including the `?.` form |
| The C# imports and references resolve | `python Tools/check_csharp_usings.py` checks that every cross-namespace type is imported and that every cross-assembly type is referenced |
| The checkers are tested against known-bad input | `Tests/Geospatial/test_csharp_checkers.py` covers valid and invalid syntax, declared and undeclared static, instance and conditional members, missing imports and missing assembly references, and unbalanced code |
| The archive path check is pinned | `Assets/Geospatial/Tests/EditMode/EarthAssetBootstrapTests.cs` accepts entries inside the data root and rejects absolute, drive-qualified, UNC and root-escaping entries; like every Unity test it has not run yet |
| The floating origin is arithmetically correct | The rebase keeps the character's geographic position and moves its world position from 100 134.8 m to 101.7 m from the Unity origin, checked against the Python reference implementation |
| The source fetcher works from a clean directory | `python Tools/fetch_sources.py --output /tmp/fetchtest-clean` fetched the Natural Earth vectors and the shaded relief into an empty directory, and the relief raster matched its expected 131 328 472 bytes |
| The packs are geographically correct | `Tests/Geospatial/test_orientation.py` asserts that the Pacific, the Arctic Ocean and the South Atlantic are below sea level and that the Sahara, the Amazon, Siberia and Antarctica are at or above it, straight out of the shipped tiles |
| The data archive is reproducible | `python Tools/stage_unity_data.py --check` passes; the archive is written deterministically |
| GitHub CI runs the non-Unity gates | Run `52586452267`: the repository-hygiene and geospatial-pipeline jobs pass, including staging and verifying the data archive |

## Incomplete

| Item | What is missing |
|---|---|
| **Unity compilation** | The C# has never been compiled.  There is no Unity editor, no C# compiler, no Android SDK and no GPU in the build environment.  GitHub CI now reaches the Unity licence preflight and stops there because no usable licence strategy secret is configured; the first run with a valid licence will surface the real compiler errors. |
| **APK build** | No APK exists.  `Assets/Editor/EarthBuildScript.cs` implements the build, but it has never been executed. |
| **Signed release** | No keystore exists yet.  The owner must generate one and store it as a GitHub secret. |
| **Installation and launch** | Nothing has been installed on a device. |
| **Rendering verification** | Nothing has been rendered.  No screenshot of EARTH exists. |
| **Updater end to end** | `EarthUpdateManager` is written but the check → download → verify → install path has never run against a real GitHub release. |
| **Physical-device exploration** | No device test, no frame-rate measurement, no memory measurement. |
| **Measured terrain** | See the blocked section. |

## Blocked

| Blocker | Why it is blocked | What would unblock it |
|---|---|---|
| **No measured global DEM** | The six authoritative elevation and land-cover sources (ETOPO 2022, Copernicus DEM GLO-30, NASA SRTM 1 arc-second, ESA WorldCover, HydroSHEDS, EGM2008) are all behind hosts that the build environment could not reach, or that require a CDSE account.  The `pinpacho/geodypy` ETOPO candidates turned out to be HTML or notebook files, and the rasterio `N10W110.hgt` fixture is synthetic.  A synthetic or mislabelled DEM is worse than an honest coarse one, so none was used. | Network access to the provider hosts, or CDSE credentials, or a maintained public mirror.  The pipeline already supports the ingestion; see `Documentation/DATA_PIPELINE.md`. |
| **No Unity licence configured for CI** | The local environment has no Unity, Android SDK/NDK or GPU.  In GitHub, run `52586452267` passes the repository and geospatial jobs, then the Unity job fails at its credential preflight: no Personal (`UNITY_EMAIL`/`UNITY_PASSWORD`), Professional (`UNITY_SERIAL` plus account secrets) or Enterprise/Industry (`UNITY_LICENSE`) strategy is configured. | Add one licence strategy as repository secrets in GitHub Settings → Secrets and variables → Actions.  Never paste secret values into chat, issues or commits.  Then re-run the `ci` workflow. |
| **No physical Android device** | No device is attached and no device farm is configured. | A physical device with Android 8.0 or later. |
| **No Drive connector write access confirmed** | The Google Drive connector is connected for this session, but no upload has been attempted yet because there is no verified release to back up. | A successful release.  The backup is a secondary archive, never the source of truth. |

## Next tasks

In order.

1. **Compile the Unity project.**  Run the `ci` workflow on a branch with a
   Unity licence secret and fix every compilation error.  The static review
   has already fixed the `EARTH.Geospatial` imports in the gameplay
   assembly, the URP camera-data namespace and assembly reference in the
   quality manager, the nested `EarthWeatherModel.WeatherSample` type
   reference in the vegetation system, the gzip handling in the quantized-mesh
   decoder, the missing namespace imports in the editor, gameplay and user
   interface assemblies, the missing `EARTH.Update` assembly reference in the
   user interface assembly, the broken floating-origin rebase, the broken
   download-provider cursor reads and the broken intent construction in the
   updater.
2. **Wire the C# golden vectors.**  `Assets/Geospatial/Tests/EditMode/EarthGeodesyGoldenTests.cs`
   is written against the committed vectors; it has never run.
3. **Build a signed APK.**  Generate the keystore, store it as a secret,
   run the `android-build` workflow and check the APK with `apksigner`.
4. **Install and launch on a device.**  Capture the first screenshot.
5. **Verify the terrain.**  Confirm that the tiles load, that the seams are
   invisible in motion, and that the origin rebase does not produce a visible
   jump.
6. **Run the updater end to end** against a real GitHub release.
7. **Execute the manual QA checklist** in
   `Documentation/QA_TEST_PLAN.md` and record the results in `QA_REPORT.md`.
8. **Ingest a measured DEM** and rebuild the terrain pack.  This is the
   single change that most affects how the game looks and feels.
9. **Only then** write the next-phase plan.

## Environment constraints

| Constraint | Value |
|---|---|
| Operating system | Debian 12, x86_64 |
| CPU / memory | 2 vCPU, 3.8 GiB RAM |
| GPU | none |
| Unity editor | not installed |
| Android SDK / NDK | not installed |
| Java / C# compiler | not installed |
| Python | available in `.venv` with NumPy, Rasterio, pytest, pyshp, pyproj, Shapely and Pillow |

Everything in the "Verified" table was produced inside this environment.
Everything that needs a GPU, an editor, a compiler or a device was produced
nowhere, and is therefore not claimed.
