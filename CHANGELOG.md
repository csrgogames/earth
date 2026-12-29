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
- **Tests**: 178 Python tests, including known-good and known-bad sources for the C# static checkers, an EditMode golden-vector suite
  that pins the C# geodesy to the Python reference, and a PlayMode suite for
  the origin, the character controller, the save system, the tile selection
  and the spawn validator.
- **Repository tooling**: a repository validator that checks the required
  files, the version, the Unity pin, the package manifest, the application
  id and the workflows; four C# static checkers that work without a
  compiler — a textual one that catches unbalanced brackets, undeclared
  types, undeclared members and unknown namespaces, a tree-sitter one that
  parses every file with the real C# grammar, an AST one that checks the
  member accesses, and an assembly one that checks the namespace imports
  and the assembly references; a deterministic data staging tool; and a
  source fetcher that reproduces the Natural Earth downloads.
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
- **The floating origin.**  `EarthOrigin.Rebase` moved the origin object
  instead of the world, so the geographic position of the player jumped by
  the rebase distance every time the origin was rebased.  The frame origin
  now stays at the Unity world origin, the frame is re-anchored at the
  player's snapped position, and the player, the camera, the terrain and
  the vegetation each recompute or rebuild their positions in the new
  frame.  Two PlayMode tests pin the behaviour.
- **The missing imports and assembly references.**  The scene builder, the
  weather system and the user interface used types from other assemblies
  without importing their namespaces or referencing their assemblies.
- **The updater's download reads.**  The download cursor was read with
  `getColumnInt` on a column *name*, and the download request and the
  install intent were constructed as class objects rather than instances,
  so neither the download nor the install would have worked.
- **The release signing fallback.**  A release build without signing
  material fell back to the debug keystore, which cannot upgrade an
  installed release.  The build now fails unless the operator sets
  `EARTH_ALLOW_DEBUG_SIGNING=1` explicitly, the temporary keystore has a
  GUID name owned by the build process, and it is removed in a `finally`
  block whatever the outcome of the build.
- **The CI workflows.**  The geospatial job asked for the staged archive
  before creating it, and the Unity jobs referenced a `unity-activate`
  major version that does not exist, so both failed before doing any work.
  The archive is now staged and then verified, and the activation and
  builder steps use the inputs and environment variables the current
  GameCI actions define.
- **The archive extraction.**  The bootstrap wrote every archive entry to
  the path named by the entry, so a tampered archive could write outside the
  data directory.  Every entry path is now resolved and checked against the
  data root before anything is written.
- **The source fetcher.**  `git pull` only learned to pass the blob filter
  through in git 2.41, so the fetch failed on the git versions that the
  distributions ship.  It now fetches and checks out explicitly, and it
  only downloads the layers that the pipeline reads.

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
