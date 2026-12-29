# QA report

**EARTH — Phase 1**

**Status: NOT VERIFIED.**

No build has been produced, nothing has been installed, and nothing has
been run on a device.  This report records the results that exist and
states plainly which results do not.

Report date: 2026-12-29
Commit: `5fdd5abcd15a19b2016a26ab7383a8acc3f1371c` plus the working tree
Version: 0.1.0 (unreleased)
Build type: none — no APK exists

---

## 1. The summary

| Area | Result |
|---|---|
| The offline geospatial pipeline | **Pass** — 166 tests passed |
| The reference vectors | **Pass** — the C# and the Python agree on the committed vectors |
| The lunar phase catalogue | **Pass** — 30 of 30 phase instants within 0.80 minutes |
| The terrain pack seams | **Pass** — 0.0 m on every sampled neighbour pair |
| The data orientation | **Pass** — the ocean and the land are where they belong |
| The Unity compilation | **Not run** — no editor in this environment |
| The EditMode and PlayMode tests | **Not run** — they need the editor |
| The APK build | **Not run** |
| The install and the launch | **Not run** |
| The rendering | **Not run** — there is no screenshot of EARTH |
| The performance | **Not run** — no frame-rate or memory measurement exists |
| The updater end to end | **Not run** |
| The device exploration | **Not run** |

## 2. The automated results

### 2.1 The geospatial suite

```
$ python -m pytest Tests/Geospatial -q
166 passed, 18 warnings in 1.01s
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
the C# static check passed (30 files, 70 types, 8 namespaces)
```

The C# check is not a compiler.  It catches the unbalanced brackets, the
undeclared types, the undeclared members and the unknown namespaces that a
compiler would catch first, which is worth having in an environment with no
editor.  It found and fixed a real error: the vegetation system referenced
`EarthWeatherModel.WeatherSample`, which is not a nested type and would not
have compiled.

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
| 1 | The C# has never been compiled | **Blocker** | The first CI run will surface real errors.  The static review has already fixed the missing `EARTH.Geospatial` imports in the gameplay assembly, the URP camera-data namespace and assembly reference in the quality manager, the nested `EarthWeatherModel.WeatherSample` type reference in the vegetation system, and the gzip handling in the quantized-mesh decoder. |
| 2 | There is no measured global DEM | **Blocker for visual quality** | The land is flat at 0 m.  Six authoritative sources are recorded as not ingested. |
| 3 | The land cover is a 0.25° region classification | Major | ESA WorldCover is the intended 10 m source. |
| 4 | The weather is climatology, not a forecast | Major | The interface says so. |
| 5 | The bathymetry is a depth-class layer | Moderate | Real classes, not a measured grid. |
| 6 | The updater has never run end to end | Major | The code is written and the manifest validation is strict, but no release has existed to update from. |
| 7 | The release signing key does not exist | **Blocker for release** | The owner must generate it and back it up in two places. |
| 8 | The scene is generated, not hand-authored | Informational | `EarthSceneBuilder` builds it from code so that it stays reviewable. |
| 9 | The terrain shader is a plain material | Moderate | There is no triplanar or slope-based blending yet. |
| 11 | The updater's install step is untested | Major | The download goes through Android's download provider so that the installer receives a readable `content://` URI; the `file://` form is refused from Android 7.0.  The path has never been run. |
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
