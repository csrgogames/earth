# EARTH architecture

This document describes how the client is put together: the coordinate
system, the globe and ground cameras, the terrain streaming, the physics,
the weather and the Android design.

---

## 1. The coordinate system

EARTH uses the **WGS84 ellipsoid** as its reference surface.  Everything —
the terrain, the player, the globe camera, the coordinate readouts — is
defined by a geodetic position `(latitude, longitude, height)` where the
height is measured along the ellipsoid normal, in metres.

`Assets/Geospatial/Runtime/EarthGeodetic.cs` implements the conversions:

| Conversion | Method |
|---|---|
| Geodetic → ECEF | The closed-form geodetic-to-cartesian formula on the ellipsoid |
| ECEF → geodetic | Bowring's method with a Newton refinement for the height |
| ECEF → ENU | The local tangent frame at a reference point |
| ENU → ECEF | The inverse of the above |
| Distance | The haversine formula on the sphere of equal radius, then the Vincenty inverse for the final value |
| Bearing | The initial great-circle bearing |
| Destination | The direct geodesic problem |

`Assets/Geospatial/Runtime/EarthOrigin.cs` holds the **floating origin**.
The scene is rendered in a local tangent frame centred on a point near the
player, so that Unity's single-precision world coordinates never lose
precision, no matter how far the player walks.  The origin is snapped to a
grid so that repeated rebases do not jitter.

The frame origin sits at the Unity world origin, and a Unity world position
is the ENU offset of a geographic point from that origin.  When the player
moves far enough from the origin, `EarthOrigin.Rebase` re-anchors the frame
at the player's snapped geographic position and announces the change:

| Object | Reaction to a rebase |
|---|---|
| Player | Recomputes its world position from its authoritative geographic position, so the position is preserved exactly |
| Camera | Snaps to the player instead of gliding across the world |
| Terrain streamer | Rebuilds every resident mesh in the new frame |
| Vegetation | Regenerates the population around the new anchor |

The objects that hold a world position recompute it from their geographic
position rather than translating it, so no residual error accumulates: the
player's geographic coordinates are unchanged by a rebase.

The Python pipeline in `DataPipeline/earthpy/geodesy.py` is the **reference
implementation** of the same algorithms.  `Tools/generate_golden_vectors.py`
writes a set of expected values, and the EditMode test suite asserts the
C# against them, so the two implementations cannot drift apart.

## 2. The two cameras

| Camera | Purpose | Behaviour |
|---|---|---|
| **Globe camera** | Seeing the planet from far away | Orbits the centre of the WGS84 ellipsoid.  Picking converts a screen position into a geographic coordinate by intersecting the pick ray with the ellipsoid, which is exact. |
| **Third-person camera** | Playing on the ground | Follows the player with a spring, collides with the terrain, and stays above the ground surface. |

`Assets/UI/EarthGlobePicker.cs` contains the globe camera and the picking
mathematics.  `Assets/Gameplay/ThirdPersonCameraRig.cs` contains the
follow camera.

## 3. The terrain

### 3.1 The format

Terrain is stored in the open `quantized-mesh-1.0` format
(<https://github.com/CesiumGS/quantized-mesh>), which the client reads
directly:

```
88-byte header: centre (ECEF), height range, bounding sphere, horizon point
uint32          vertex count
uint16[]        u    (east within the tile, zig-zag deltas)
uint16[]        v    (north within the tile, zig-zag deltas)
uint16[]        height (quantised, zig-zag deltas)
uint32          triangle count
uint16[]        indices (high-water-mark encoded)
edge lists      west, south, east, north
```

`Assets/Geospatial/Runtime/QuantizedMeshTile.cs` decodes it;
`DataPipeline/earthpy/quantized_mesh.py` encodes it.  The two are kept in
agreement by the test suite.

The shipped tiles are gzipped, which is what the Cesium terrain format
serves and what the pipeline writes.  The decoder sniffs the gzip magic
number, so a compressed and an uncompressed tile both work.

### 3.2 The quadtree

The tiling scheme is the Cesium **geographic** quadtree: level 0 is two
tiles wide and one tile high, and every level doubles the width and the
height.  A tile's rectangle is a geographic rectangle in degrees, so the
tile grid is conformal to the lat/lon grid and the poles stay at the top and
the bottom.

`Assets/Geospatial/Runtime/EarthTilingScheme.cs` implements it, and
`DataPipeline/earthpy/tiling.py` is the reference.

### 3.3 Streaming

`Assets/Geospatial/Runtime/EarthTerrainStreamer.cs` decides which tiles
should be resident:

1. The camera position is converted to a geographic position.
2. For every level, the tiles that could plausibly be visible are
   enumerated, and a screen-space-error criterion decides whether each one
   is needed.
3. The tiles that are needed but not resident are queued for loading.
4. The tiles that are resident but no longer needed are evicted, oldest
   first, until the memory budget is respected.

Tile payloads come from an `IEarthTileProvider`.  The built-in provider
looks in three places, in order: the on-device cache, the extracted data
directory, and an optional remote endpoint.  A tile that cannot be found
anywhere is simply absent; the game never shows a fabricated placeholder
for it.

### 3.4 Collision and height queries

Every tile produces a `MeshCollider`, so the physics engine sees the real
geometry.  A regular height grid is also extracted from the decoded mesh so
that the character controller, the camera and the spawn validator can query
the ground height analytically instead of relying on a ray cast.

`TrySampleHeight` performs a bilinear interpolation inside the grid and
returns `false` when no resident tile covers the position — which is how
the gameplay systems know that the ground is not ready yet.

## 4. Physics and the character

`Assets/Gameplay/PlayerCharacterController.cs` drives a Unity
`CharacterController`.  The player walks, runs, jumps and crouches.  The
movement is in the local tangent frame, so "forward" means "north" and
"right" means "east" no matter where on the planet the player is standing.

Gravity is applied along the local vertical, which is the ellipsoid normal
at the player's position.  At the scale of a walking character this is
indistinguishable from a uniform 9.81 m/s², but it is the correct model and
it keeps the character attached to the terrain at high latitude.

Swimming is detected from the land-cover class and the local water level.

## 5. The natural world

### 5.1 Land cover

`Assets/Geospatial/Runtime/EarthLandCover.cs` samples the 0.25° class
raster that the pipeline produces from Natural Earth's geography regions.
The classes are ocean, inland water, ice, desert, mountain, tundra, plain,
plateau, lowland, wetland, valley, foothills and vegetated.

The raster is a **north-up** image, and the sampler maps a latitude to a
texture row with `(latitude + 90) / 180`, which is only correct for a
north-up image.  The orientation is pinned by the Python test suite.

### 5.2 Vegetation

`Assets/Gameplay/EarthVegetationSystem.cs` places vegetation from the
land-cover class, the elevation, the latitude and a deterministic hash.
The same place always produces the same vegetation, so the world does not
shuffle between visits.

### 5.3 Hydrology

The hydrology pack holds the real Natural Earth rivers and lakes as
geometry, clipped per tile.  The client renders them as water surfaces at
the local water level.

### 5.4 The sky

`Assets/Gameplay/EarthSkySystem.cs` computes the real position of the Sun
from the UTC time and the player's position, and drives the directional
light, the ambient light and the sky colour from it.  The lunar position and
phase come from the complete Meeus series in
`Assets/Geospatial/Runtime/EarthLunarTables.cs`.

The ΔT (TT − UT1) values are approximated from a polynomial fit, which is
good to about a second over the modern era.  The lunar phase catalogue in
`Tools/validate_lunar_phases.py` reproduces all thirty published 2023–2024
phase instants within 0.80 minutes.

### 5.5 Weather

`Assets/Gameplay/EarthWeatherSystem.cs` evaluates a deterministic
climatological model: banded circulation for the wind, an annual and a
diurnal cycle for the temperature, and a noise field for the humidity and
the cloud cover.  Precipitation is spawned as particles and the fog
responds to the humidity.

**The model is not a forecast and the interface says so.**  The HUD shows
"climatology (offline)" and the debug overlay reports the source.  A live
forecast source can be added behind the same interface, and the status
string changes with it.

## 6. The interface

| Screen | What it does |
|---|---|
| **HUD** | Coordinates, elevation, compass, UTC time, weather, and the data-quality readout |
| **Touch controls** | A left virtual stick, a right-hand look area, and the jump, run, crouch, map and pause buttons |
| **Settings** | The quality tier, the frame-rate cap, the look sensitivity, the stick size, the button opacity, the look inversion, the left-handed layout, the clock mode, the Wi-Fi-only downloads, the updater and the credits |
| **Globe** | The orbiting globe camera and the coordinate picker |
| **Debug overlay** | The frame rate, the memory use, the tile counts, the origin and the data status |

Everything in the interface is built from code so that the project stays
reviewable in source control and the layout can follow the settings.

## 7. The updater

`Assets/Update/EarthUpdateManager.cs` checks the GitHub release feed,
downloads the APK, verifies its SHA-256 and its size against the release
manifest, and hands it to Android's package installer.

The manifest is validated strictly: the schema, the package identity, the
version, the HTTPS host, the release tag, the size and the checksum must
all be right, and a downgrade is rejected rather than offered.

**The final approval is always the user's.**  Android shows its own install
confirmation, and the per-source "install unknown apps" setting governs
whether the request is allowed at all.  The app never attempts to bypass
either, and it never claims a silent install.

## 8. The Android design

| Setting | Value |
|---|---|
| Application id | `com.csrgo.earth` (permanent) |
| Minimum SDK | 26 (Android 8.0) |
| Target SDK | 34 |
| Architectures | `arm64-v8a` |
| Scripting backend | IL2CPP, release configuration |
| Graphics APIs | Vulkan, then OpenGL ES 3 |
| Orientation | Landscape |
| Graphics jobs | Enabled |

The data packs are shipped as one archive in `StreamingAssets`.  On the
first launch `EarthAssetBootstrap` extracts the archive into the app's
private storage; the extraction is versioned by the archive's SHA-256, so an
update replaces the data instead of leaving stale tiles behind.

The quality tiers (`Assets/Geospatial/Runtime/EarthQualityManager.cs`)
control the render scale, the shadow distance, the tile budget, the
vegetation density, the weather particles and the frame-rate cap.  The tier
is chosen from the device's capabilities on the first launch and can be
changed at any time.

## 9. The build

`Assets/Editor/EarthBuildScript.cs` performs the batch-mode Android build:
it configures the player settings, applies the signing identity from the
environment, builds the APK, verifies it with `apksigner` and `aapt`,
computes the SHA-256, and writes `release-manifest.json` and
`SHA256SUMS.txt` next to it.

`Assets/Editor/EarthSceneBuilder.cs` builds the playable scene from code, so
the scene file is generated rather than hand-authored and can never drift
out of sync with the scripts.

## 10. The repository layout

```
Assets/
  Geospatial/Runtime/     geodesy, tiling, meshes, origin, streaming, data
  Geospatial/Tests/       EditMode tests
  Gameplay/               character, camera, sky, weather, vegetation
  UI/                     HUD, controls, settings, globe
  Update/                 release manifest and updater
  Editor/                 build script and scene builder
DataPipeline/earthpy/     the offline geospatial pipeline
data/                     the manifest, the base layers and the packs
Tools/                    repository tooling
Tests/Geospatial/         the Python test suite
Tests/PlayMode/           the Unity PlayMode tests
Documentation/            this and the other documents
```
