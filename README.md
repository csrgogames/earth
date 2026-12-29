# EARTH

**One Planet. Infinite Possibilities.**

A real-world, planet-scale 3D Earth exploration game for Android.

EARTH is not a diorama and not a fantasy island.  It streams the real
geometry of the planet: real coastlines, real rivers and lakes, real
mountain ranges, and a day and night cycle driven by the real position of the
Sun.  You walk on it.

---

## What is in this repository

| Path | What it is |
|---|---|
| `Assets/` | The Unity 6 project: runtime, gameplay, UI, updater, editor tooling and tests |
| `DataPipeline/` | The offline Python geospatial pipeline that produces the shipped data packs |
| `data/` | The dataset manifest, the global base layers and the built data packs |
| `Tools/` | Repository tooling: golden vectors, lunar validation, data staging, repository validation, C# static checks |
| `Tests/Geospatial/` | The Python test suite for the pipeline |
| `Documentation/` | Architecture, pipeline, QA and release documentation |
| `.github/workflows/` | Continuous integration, the Android build and the release workflow |

## Current status

Phase 1 is **NOT COMPLETE**.  The reason is stated plainly in
[`BUILD_STATUS.md`](BUILD_STATUS.md) and repeated in
[`QA_REPORT.md`](QA_REPORT.md): the code, the data pipeline and the data
packs exist and the automated geospatial tests pass, but the Unity project
has never been compiled, no APK has been built, and nothing has been run on
a physical Android device.  Nothing in this repository claims otherwise.

## Building the data packs

The shipped terrain, imagery, hydrology and land-cover data are built by the
Python pipeline from openly licensed sources.

```bash
python -m venv .venv
. .venv/bin/activate
pip install -r DataPipeline/requirements.txt

python -m pytest Tests/Geospatial -q        # the test suite
python Tools/generate_golden_vectors.py --check   # cross-language reference vectors
python Tools/validate_lunar_phases.py             # the lunar phase catalogue
python Tools/stage_unity_data.py                  # stage the packs for the Unity build
```

The C# is checked without a Unity editor:

```
python -m pip install -r Tools/requirements.txt
python Tools/check_csharp.py             # brackets, types, members, namespaces
python Tools/check_csharp_syntax.py      # the real C# grammar
python Tools/check_csharp_members.py     # the member accesses
python Tools/check_csharp_usings.py      # the imports and the assembly references
```

The full command reference is in
[`Documentation/DATA_PIPELINE.md`](Documentation/DATA_PIPELINE.md).

## Building the Android application

The application is built in CI with a pinned Unity 6 editor.

1. Add the repository secrets described in
   [`Documentation/RELEASE_PROCESS.md`](Documentation/RELEASE_PROCESS.md):
   the Unity licence strategy in
   [`Documentation/RELEASE_PROCESS.md`](Documentation/RELEASE_PROCESS.md)
   (`UNITY_EMAIL`/`UNITY_PASSWORD` for a Personal licence, plus
   `UNITY_SERIAL` for a Professional licence, or a valid
   Enterprise/Industry `UNITY_LICENSE`), and
   `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`,
   `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`.
2. Push a branch: the `android-build` workflow produces an APK artefact.
3. Tag the commit `v<version>`: the `release` workflow publishes a signed
   APK, its checksum and the release manifest that the in-app updater reads.

The build produces an ARM64 (`arm64-v8a`) release APK with a permanent
application id of `com.csrgo.earth`, a minimum Android SDK of 26 (Android
8.0) and a target SDK of 34.

## Controls

| Action | Control |
|---|---|
| Move | Left virtual stick, or the `W A S D` keys on a connected gamepad |
| Look | Drag anywhere on the right of the screen, or the mouse |
| Run | The run button, or the left shift key |
| Jump | The jump button, or the space bar |
| Crouch | The crouch button, or the control key |
| Map | The globe button |
| Settings | The pause button |

The layout mirrors for left-handed players, and the look sensitivity, the
stick size and the button opacity are all adjustable in the settings panel.

## Data limitations

These are the honest limitations of what the game currently ships:

* **The terrain is not yet a measured digital elevation model.**  The
  pipeline produces a globally consistent terrain pack, but the heights it
  contains come from a coarse global base, not from Copernicus DEM GLO-30,
  NASA SRTM or ETOPO.  Those three sources are recorded in
  `data/manifest.json` as `not_ingested` with the reason.  Until one of them
  is ingested, the ground does not have real mountains.
* **The land-cover map is a 0.25° region classification**, not a 10 m
  land-cover map.  ESA WorldCover is the intended source and is recorded as
  `not_ingested`.
* **The weather is climatology, not a forecast.**  The model is
  deterministic and reproducible, and the interface says so.
* **The bathymetry is a depth-class layer**, not a measured bathymetric grid.

[`DATA_SOURCES.md`](DATA_SOURCES.md) lists every dataset, its licence and
its exact status.

## Contributing

1. Fork the repository and work on a branch.
2. Keep the Python pipeline and the C# runtime in agreement: the pipeline is
   the reference implementation of the geodesy algorithms, and
   `Tools/generate_golden_vectors.py --check` in CI enforces it.
3. Never commit a signing key, a credential or a bulk raw dataset.  The
   repository validation in `Tools/validate_repository.py` fails the build
   if one appears.
4. Open a pull request.  CI runs the geospatial suite, the Unity EditMode
   tests and the Unity PlayMode tests.

## Licence

The project source code is under the MIT licence; see [`LICENSE`](LICENSE).
The data, imagery and terrain keep their own licences; see
[`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) and
[`DATA_SOURCES.md`](DATA_SOURCES.md).
