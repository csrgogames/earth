# The data pipeline

Every pack the client ships is built by the Python pipeline in
`DataPipeline/`.  The pipeline is reproducible: the same inputs always
produce the same outputs, and every command below is the command that
produced the committed packs.

---

## 1. Setting up

```bash
python -m venv .venv
. .venv/bin/activate
pip install -r DataPipeline/requirements.txt
```

The pipeline imports as `earthpy` from the `DataPipeline` directory:

```bash
cd DataPipeline
python -m earthpy.cli --help
```

## 2. Fetching the sources

The bulk sources are not committed.  Fetch them with:

```bash
python Tools/fetch_sources.py --output /tmp/earth-sources
```

That produces:

| Path | Contents |
|---|---|
| `/tmp/earth-sources/natural-earth-vector` | The 1:10m physical vectors, geography regions, marine polygons and cultural layers |
| `/tmp/earth-sources/natural-earth-raster` | The global shaded-relief raster `GRAY_LR_SR_OB.tif` |

Both are public domain.  The script verifies the size of the relief raster
so that a truncated download cannot be mistaken for a complete one.

## 3. Building the packs

Run these from the `DataPipeline` directory.

### 3.1 The global base

```bash
python -m earthpy.cli build-base \
    --natural-earth /tmp/earth-sources/natural-earth-vector \
    --output ../data/base \
    --resolution 0.25
```

This rasterises the Natural Earth land polygons, the bathymetry depth
zones and the geography regions onto a 720 × 1440 grid at 0.25°, and writes
`base_surface.tif`, `land_mask.tif`, `bathymetry_depth.tif` and
`base.json`.

The land surface is at the base level (0 m) because no measured DEM has been
ingested.  `base.json` records that fact in its `notes`, and the runtime
labels the coverage as coarse and unmeasured until a DEM pack is installed.

### 3.2 The terrain pack

```bash
python -m earthpy.cli build-terrain \
    --surface ../data/base/base_surface.tif \
    --output ../data/pack/terrain \
    --max-level 4 --grid-size 33 \
    --source-dataset "Natural Earth 1:10m physical vectors (coarse base, no measured DEM)" \
    --source-resolution "0.25 deg" \
    --verify-edges --max-edge-difference 0.0
```

This produces 682 tiles over levels 0–4.  Every tile in the pyramid uses the
**same** height quantisation range, which is what makes the shared edges
decode to bit-identical heights.  The `--verify-edges` step checks the
neighbouring tiles explicitly; a crack-free pack reports exactly `0.0`.

### 3.3 The imagery pack

```bash
python -m earthpy.cli build-imagery \
    --raster /tmp/earth-sources/natural-earth-raster/10m_rasters/GRAY_LR_SR_OB/GRAY_LR_SR_OB.tif \
    --output ../data/pack/imagery \
    --max-level 4 --tile-pixels 256 \
    --source-dataset "Natural Earth 1:10m shaded relief (GRAY_LR_SR_OB)" \
    --source-resolution "1:10m" \
    --licence "Public domain (Natural Earth terms of use)"
```

This produces 682 optimised 256 × 256 JPEG tiles, 4,675,005 bytes in total.

### 3.4 The hydrology pack

```bash
python -m earthpy.cli build-hydrology \
    --rivers /tmp/earth-sources/natural-earth-vector/10m_physical/ne_10m_rivers_lake_centerlines.shp \
    --lakes   /tmp/earth-sources/natural-earth-vector/10m_physical/ne_10m_lakes.shp \
    --output ../data/pack/hydrology \
    --max-level 5 \
    --source-dataset "Natural Earth 1:10m rivers and lakes" \
    --source-resolution "1:10m" \
    --licence "Public domain (Natural Earth terms of use)"
```

This produces 846 gzip-compressed tiles over levels 0–5, 14,642,696 encoded
bytes.  The geometry is clipped per tile with a proper polygon clip for the
lakes and a segment clip for the rivers, so a lake that straddles a tile
boundary appears in both tiles without a seam.

### 3.5 The land-cover pack

```bash
python -m earthpy.cli build-landcover \
    --natural-earth /tmp/earth-sources/natural-earth-vector \
    --output ../data/pack/landcover \
    --resolution 0.25
```

This produces the class raster, the runtime PNG and the provenance JSON.

## 4. Verifying

```bash
# The manifest of the datasets and their ingestion state.
python -m earthpy.cli validate-manifest --manifest ../data/manifest.json

# The seams of the terrain pack.
python -m earthpy.cli verify-pack --directory ../data/pack/terrain \
    --levels 0-4 --max-edge-difference 0.05

# The reference vectors and the lunar phase catalogue.
python Tools/generate_golden_vectors.py --check
python Tools/validate_lunar_phases.py
```

## 5. Staging the packs for the Unity build

The Unity project does not commit the packs.  The staging tool packs them
deterministically into `Assets/StreamingAssets/earthdata.zip`:

```bash
python Tools/stage_unity_data.py
python Tools/stage_unity_data.py --check   # fails when the archive is stale
```

The archive is written with a fixed timestamp and sorted entries, so an
unchanged input produces a byte-identical archive.  The current archive is
20,500,880 bytes.

## 6. The orientation convention

**Every raster in the pipeline uses the same convention: `grid[row, col]`
has row 0 at the northern edge and column 0 at the western edge.**

This is easy to get wrong and it is invisible when it goes wrong, because
the pipeline still produces a plausible-looking globe — just the wrong way
round.  The convention is therefore pinned in three places:

* `demio.write_geotiff` writes a standard north-up transform, and
  `demio.read_geotiff_north_up` guarantees the row order for any raster,
  flipping a south-up one when it meets it.
* `vectors.rasterize_features` produces a north-up array.
* `terrain_pack._sample_bilinear` samples a north-up grid.

`Tests/Geospatial/test_orientation.py` checks the writers, the rasteriser,
the base layer and the shipped terrain pack against real geography: the
Pacific must be below sea level, the Sahara and the Amazon must be at or
above it, and the Arctic Ocean must be deep.

## 7. The quantized-mesh codec

`DataPipeline/earthpy/quantized_mesh.py` implements the open
`quantized-mesh-1.0` specification:

* an 88-byte header,
* zig-zag encoded deltas for `u`, `v` and `height`,
* high-water-mark encoding for the indices,
* north and south edge lists that are on the correct geographic side,
* 4-byte alignment before every `uint32` field.

The format has a 16-bit and a 32-bit index variant; the encoder chooses the
32-bit one when there are more than 65,536 vertices.  The C# decoder in
`Assets/Geospatial/Runtime/QuantizedMeshTile.cs` mirrors the Python
implementation byte for byte, and the test suite proves the two agree.

## 8. What is not in the pipeline yet

The ingestion path for a measured DEM exists and is unit-tested, but no
authoritative DEM has been fetched.  The six designated sources and the
reason each one is missing are recorded in `data/manifest.json` and
summarised in [`DATA_SOURCES.md`](../DATA_SOURCES.md).

When one becomes available:

1. Fetch it with the provider's own tooling.
2. Convert it to a GeoTIFF on the WGS84 ellipsoid, applying the geoid
   correction with `demio.apply_geoid_correction` when the source is
   orthometric.
3. Pass it to `build_global_base` as `land_elevation_grid`.
4. Rebuild the terrain pack.

The runtime already reads the provenance from `base.json`, so the labels in
the interface change on their own.
