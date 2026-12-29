# Changelog

All notable changes to EARTH are recorded here.  The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project
uses [semantic versioning](https://semver.org/spec/v2.0.0.html).

The Android `versionCode` increases monotonically and is derived from the
number of commits on the release branch; it is never reused.

## [Unreleased]

Nothing has been released.  There is no APK and no GitHub release.

## [0.1.0] - unreleased

The first working increment.  It contains the data pipeline, the data packs,
the Unity runtime, the updater and the CI, but it has never been compiled or
run, so it is not published.

### Added

- **Offline geospatial pipeline** (`DataPipeline/`): elevation raster I/O with
  datum handling, a corrected SRTM HGT parser, a geographic quadtree, a
  quantized-mesh codec, a terrain pyramid builder with explicit-neighbour
  crack verification, an imagery pyramid builder, a geometry-aware hydrology
  codec, a land-cover class pack builder and a dataset provenance manifest
  with required ingestion-state validation.
- **Real Natural Earth data**: 1:10m physical vectors, global shaded relief,
  the global base surface, the bathymetry depth zones and the land mask.  The
  provenance manifest records six further authoritative datasets that are
  **not** ingested and why.
- **Data packs**: 682 terrain tiles over levels 0–4 with 0.0 m sampled seam
  differences, 682 imagery tiles, 846 hydrology tiles over levels 0–5 and a
  1,440×720 land-cover class raster.
- **Unity 6 runtime** (`Assets/Geospatial/Runtime/`): WGS84/ECEF/ENU
  geodesy, the complete Meeus lunar series, a geographic tiling scheme, a
  quantized-mesh decoder, a floating origin with rebase rebuilding, an
  asynchronous terrain streamer with provider fallback and an LRU memory
  budget, a land-cover lookup, deterministic vegetation, a quality-tier
  manager, persisted settings, versioned saves with a rolling backup, a
  truthful debug overlay and a spawn validator.
- **Gameplay** (`Assets/Gameplay/`): a third-person character controller
  with walk, run, jump and crouch, a third-person camera rig, a solar sky
  driven by the real Sun position, a deterministic weather model and a
  land-cover-driven vegetation system.
- **Interface** (`Assets/UI/`): a HUD with coordinates, compass, elevation,
  time and a truthful weather status, Android touch controls with a mirrored
  left-handed layout, a settings panel wired to real behaviour, and a globe
  picker that converts a screen position into a geographic coordinate by
  intersecting the pick ray with the WGS84 ellipsoid.
- **Updater** (`Assets/Update/`): a release-manifest validator with a strict
  schema and a package-identity check, and an update manager that checks the
  release feed, downloads the APK, verifies its SHA-256 and its size, and
  hands it to Android's installer.  The final approval is always the user's.
- **Build and release tooling**: a batch-mode Android build script that
  signs, verifies, checksums and writes the release manifest; a procedural
  scene builder so the playable scene lives in source control; the
  `ci`, `android-build` and `release` GitHub workflows; a repository
  validation tool; a deterministic data staging tool.
- **Tests**: 166 Python geospatial tests, an EditMode golden-vector suite
  that pins the C# geodesy to the Python reference, and a PlayMode suite for
  the origin, the character controller, the save system, the tile selection
  and the spawn validator.
- **Repository tooling**: a repository validator that checks the required
  files, the version, the Unity pin, the package manifest, the application
  id and the workflows; a C# static checker that catches unbalanced
  brackets, undeclared types, undeclared members and unknown namespaces
  without a compiler; a deterministic data staging tool; and a source
  fetcher that reproduces the Natural Earth downloads.
- **CI, the Android build and the release workflow**: `ci.yml` runs the
  geospatial suite, the reference vectors, the lunar catalogue, the manifest
  validation, the seam verification, the repository validation, the C# static
  check and the Unity EditMode and PlayMode tests.  `android-build.yml`
  builds a signed ARM64 release APK.  `release.yml` publishes the APK, its
  checksum and the release manifest.

### Fixed

- **The raster orientation.**  `demio.write_geotiff` wrote a south-up
  transform while the pipeline's sampling code assumed a north-up grid.  The
  two inversions cancelled inside the terrain builder, but the land-cover
  PNG was stored upside down, which would have put the ocean where the
  Sahara should be in the running client.  Every raster now uses one
  convention, `read_geotiff_north_up` guarantees it for any input, and
  `Tests/Geospatial/test_orientation.py` checks the shipped packs against
  real geography.
- **The gzipped terrain tiles.**  The decoder assumed a raw payload while
  the shipped tiles are gzipped, so no tile would have loaded.  The decoder
  now sniffs the gzip magic number on both sides of the pipeline.
- **The broken command line.**  `earthpy build-base` passed keyword
  arguments that the function did not accept, so the documented rebuild
  command failed.  The CLI now has a `build-landcover` command, and
  `Tests/Geospatial/test_cli.py` checks every command's arguments against
  the function it calls.

### Known limitations

- No authoritative measured global DEM has been ingested, so the terrain does
  not yet contain real mountains.
- The land-cover map is a 0.25° region classification rather than a 10 m
  land-cover map.
- The weather is climatology, not a forecast.
- Nothing has been compiled, built, installed or run on a device.  Phase 1
  is **NOT COMPLETE**.

[Unreleased]: https://github.com/csrgogames/earth/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/csrgogames/earth/releases/tag/v0.1.0
