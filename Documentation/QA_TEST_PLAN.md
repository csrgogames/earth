# The QA test plan

This is the checklist that has to be executed on a physical Android device
before Phase 1 can be called complete.  The results go into
[`QA_REPORT.md`](../QA_REPORT.md).

**Status: not executed.**  The build environment has no Android device, no
Unity editor and no GPU, so none of the device tests below have been run.
The results table in the QA report says exactly that.

---

## 1. The automated gates

These run in CI and must be green before a device test is meaningful.

| Gate | Command | Result |
|---|---|---|
| The geospatial suite | `python -m pytest Tests/Geospatial -q` | 166 passed |
| The reference vectors | `python Tools/generate_golden_vectors.py --check` | matches |
| The lunar phase catalogue | `python Tools/validate_lunar_phases.py` | worst error 0.80 min |
| The staged archive | `python Tools/stage_unity_data.py --check` | up to date |
| The dataset manifest | `python -m earthpy.cli validate-manifest` | 8 datasets |
| The terrain seams | `python -m earthpy.cli verify-pack` | 0.0 m |
| The repository layout | `python Tools/validate_repository.py` | passes |
| The Unity compilation | the `ci` workflow | **not run** |
| The Unity EditMode tests | the `ci` workflow | **not run** |
| The Unity PlayMode tests | the `ci` workflow | **not run** |

## 2. The build and the install

| # | Step | Expected | Result |
|---|---|---|---|
| 2.1 | Push a branch and run the `android-build` workflow | A signed ARM64 APK artefact | **not run** |
| 2.2 | Check the APK with `apksigner verify --print-certs` | A valid signature from the release identity | **not run** |
| 2.3 | Check the APK with `aapt dump badging` | The package `com.csrgo.earth`, the label `EARTH`, the version name and code, and `arm64-v8a` | **not run** |
| 2.4 | Install the APK on the device with `adb install` | "Success" | **not run** |
| 2.5 | Launch it with `adb shell am start` | The launcher activity starts | **not run** |
| 2.6 | Watch `adb logcat` for the first 30 seconds | No exception and no crash | **not run** |
| 2.7 | Confirm the app can update itself | The updater finds the release, downloads it, verifies the checksum and hands it to the installer | **not run** |

## 3. The visual QA

Each item is checked on the device with a screenshot attached to the QA
report.

| # | Check | Expected | Result |
|---|---|---|---|
| 3.1 | The globe view | The whole planet is visible, with the real continents in the right places | **not run** |
| 3.2 | The coastline | The coastline is recognisable against a reference map at the same scale | **not run** |
| 3.3 | The bathymetry | The ocean has a depth gradient, and the deep basins are in the right places | **not run** |
| 3.4 | The globe-to-ground zoom | The transition is continuous, with no pop and no flash of missing terrain | **not run** |
| 3.5 | The coordinate picking | A point picked on the globe matches the coordinate shown | **not run** |
| 3.6 | The tile seams | No visible cracks when standing on a level 4 boundary | **not run** |
| 3.7 | The day and night cycle | The terminator matches the real solar position for the device's clock and position | **not run** |
| 3.8 | The night sky | The Moon is in the right place and shows the right phase | **not run** |
| 3.9 | The rivers and lakes | The real rivers and lakes are where they should be | **not run** |
| 3.10 | The biomes | The vegetation matches the land-cover class under the player | **not run** |
| 3.11 | The weather | The precipitation appears and the fog thickens as the model says | **not run** |
| 3.12 | The interface | The HUD, the stick, the buttons and the settings are legible and do not overlap the action | **not run** |

## 4. The interaction QA

| # | Check | Expected | Result |
|---|---|---|---|
| 4.1 | Walk | The character moves at the walking speed and follows the terrain | **not run** |
| 4.2 | Run | The character accelerates to the running speed | **not run** |
| 4.3 | Jump | The character leaves the ground and lands cleanly | **not run** |
| 4.4 | Crouch | The character lowers and stops moving as fast | **not run** |
| 4.5 | The virtual stick | The character walks in the direction the stick points, relative to the camera | **not run** |
| 4.6 | The look drag | The camera turns with the finger, with the configured sensitivity | **not run** |
| 4.7 | The left-handed layout | The stick and the look area swap sides | **not run** |
| 4.8 | The collision | The character never falls through the terrain, even at a tile boundary | **not run** |
| 4.9 | The origin rebase | Walking far enough does not produce a visible jump | **not run** |
| 4.10 | The pause menu | The game pauses, the settings work and the game resumes | **not run** |

## 5. The performance QA

Measured with the in-game debug overlay, which reports the frame rate, the
memory use and the resident tile count.

| # | Metric | Target | Result |
|---|---|---|---|
| 5.1 | The frame rate, standing on the ground | 30 fps or better on the reference device | **not run** |
| 5.2 | The frame rate, while turning | No frame that takes longer than 33 ms | **not run** |
| 5.3 | The memory use | Under 400 MB resident | **not run** |
| 5.4 | The tile streaming | A tile arrives before the player reaches it, with no visible hole | **not run** |
| 5.5 | The first launch | The archive is extracted within a reasonable time and the progress is shown | **not run** |
| 5.6 | The battery | The screen-on time is acceptable for a 30-minute session | **not run** |
| 5.7 | The thermal behaviour | No thermal throttling during a 15-minute session | **not run** |

## 6. The data QA

| # | Check | Expected | Result |
|---|---|---|---|
| 6.1 | The provenance label | The interface names the dataset and its resolution under the player | **not run** |
| 6.2 | The coverage label | The interface says the coverage is coarse and unmeasured | **not run** |
| 6.3 | The weather label | The interface says the weather is climatology and not a forecast | **not run** |
| 6.4 | The credits | Every dataset, its version and its licence is listed | **not run** |
| 6.5 | The save | The position is restored exactly after the app is killed and relaunched | **not run** |

## 7. The release QA

| # | Check | Expected | Result |
|---|---|---|---|
| 7.1 | The version | The `versionCode` is strictly greater than the previous release | **not run** |
| 7.2 | The manifest | The release manifest matches the actual APK: the size and the SHA-256 | **not run** |
| 7.3 | The updater | The client discovers the release from the manifest | **not run** |
| 7.4 | The download | The APK downloads and its SHA-256 matches the manifest | **not run** |
| 7.5 | The install | The user approves the install and the app is replaced in place | **not run** |
| 7.6 | The rollback | The previous version's data still works after the update | **not run** |
| 7.7 | The Drive backup | The APK, the checksum, the manifest and the QA report are in the Drive archive | **not run** |

## 8. The test device

The QA report records the device it was run on.  The reference device is a
mid-range Android phone with Android 12 or later and at least 6 GB of RAM.
The exact model is recorded in the QA report.

## 9. The rule

No item is marked as passed without the actual output that shows it.  A
check that could not be run is reported as **not run**, never as passed.
