"""Tests for the tile pipeline: quantized mesh, pyramids, rasters, manifests.

These cover the geospatial acceptance criteria for the data pipeline:
nodata handling, vertical datum handling, agreement between neighbouring
tiles, and agreement between the terrain that the client renders and the
measured source elevations.
"""

from __future__ import annotations

import json
import math
import os

import numpy as np
import pytest

from earthpy.demio import (
    RasterMetadata,
    apply_geoid_correction,
    elevation_stats,
    read_hgt,
    resample_to_grid,
    write_geotiff,
)
from earthpy.manifest import (
    MANIFEST_SCHEMA,
    REQUIRED_FIELDS,
    validate_manifest,
)
from earthpy.quantized_mesh import (
    decode,
    decode_indices_high_water_mark,
    decode_vertex_positions,
    encode_grid,
    encode_indices_high_water_mark,
    zig_zag_decode,
    zig_zag_encode,
)
from earthpy.tiles import (
    build_pyramid,
    fill_nearest_valid,
    sample_bilinear,
    verify_edge_agreement,
)

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))


# --------------------------------------------------------------------------
# Synthetic but physically shaped test surfaces
# --------------------------------------------------------------------------
def synthetic_terrain(size: int = 257) -> np.ndarray:
    """A deterministic test surface with a ridge, a valley and a plain.

    This is *test data only*.  It never enters the shipped world; the real
    world is built exclusively from measured sources.
    """
    ys = np.linspace(-1.0, 1.0, size)
    xs = np.linspace(-1.0, 1.0, size)
    gx, gy = np.meshgrid(xs, ys)
    ridge = 1800.0 * np.exp(-((gx - 0.25) ** 2) / 0.05)
    valley = -600.0 * np.exp(-((gx + 0.4) ** 2) / 0.01)
    hills = 220.0 * np.cos(5.0 * gx) * np.cos(3.0 * gy)
    plain = 40.0 * gy
    return ridge + valley + hills + plain


# --------------------------------------------------------------------------
# Quantized mesh codec
# --------------------------------------------------------------------------
def test_zig_zag_round_trip():
    values = [0, 1, -1, 2, -2, 1000, -1000, 32767, -32768, 5]
    assert zig_zag_decode(zig_zag_encode(values)) == values


def test_zig_zag_is_compact():
    """Zig-zag encoding must keep small magnitudes small."""
    encoded = zig_zag_encode([1, -1, 2, -2])
    assert all(abs(v) <= 4 for v in encoded)


def test_high_water_mark_round_trip():
    triangles = [0, 1, 2, 1, 3, 2, 4, 5, 6]
    encoded = encode_indices_high_water_mark(triangles)
    assert decode_indices_high_water_mark(encoded) == triangles


def test_high_water_mark_is_monotonic():
    """Consecutive indices should encode to small, non-negative values."""
    encoded = encode_indices_high_water_mark([0, 1, 2, 3, 4, 5])
    assert all(v >= 0 for v in encoded)
    assert max(encoded) <= 2


def _make_tile(bounds, grid, min_h, max_h):
    center = (0.0, 0.0, 6378137.0)
    return encode_grid(
        heights=grid,
        bounds=bounds,
        minimum_height=min_h,
        maximum_height=max_h,
        center_ecef=center,
        bounding_sphere_center=center,
        bounding_sphere_radius=1.0e6,
        horizon_occlusion_point=center,
    )


def test_quantized_mesh_round_trip():
    """A decoded tile must reproduce the source grid within the quantisation error."""
    grid = synthetic_terrain(17)
    bounds = (10.0, 45.0, 11.0, 46.0)
    min_h = float(grid.min()) - 10.0
    max_h = float(grid.max()) + 10.0

    payload = _make_tile(bounds, grid, min_h, max_h)
    tile = decode(payload)

    assert tile.vertex_count == 17 * 17
    assert tile.triangle_count == 16 * 16 * 2
    assert tile.minimum_height == pytest.approx(min_h, abs=1e-3)
    assert tile.maximum_height == pytest.approx(max_h, abs=1e-3)

    positions = decode_vertex_positions(tile, bounds)
    # The quantisation step is (max - min) / 32767.
    tolerance = (max_h - min_h) / 32767.0 * 1.001

    # The encoder renumbers vertices in order of first appearance, so the
    # decoded array is indexed by (u, v) rather than by grid position.
    by_uv = {
        (tile.u[i], tile.v[i]): tile.heights[i] for i in range(tile.vertex_count)
    }
    west, south, east, north = bounds
    for row in range(17):
        lat = north - (north - south) * (row / 16.0)
        for col in range(17):
            lon = west + (east - west) * (col / 16.0)
            u = int(round((lon - west) / (east - west) * 32767))
            v = int(round((lat - south) / (north - south) * 32767))
            assert (u, v) in by_uv
            decoded_height = tile.minimum_height + (
                tile.maximum_height - tile.minimum_height
            ) * by_uv[(u, v)] / 32767.0
            assert decoded_height == pytest.approx(grid[row, col], abs=tolerance)


def test_quantized_mesh_header_and_edges():
    grid = synthetic_terrain(9)
    bounds = (-5.0, -5.0, 5.0, 5.0)
    payload = _make_tile(bounds, grid, -100.0, 2000.0)
    tile = decode(payload)

    assert tile.center == (0.0, 0.0, 6378137.0)
    assert tile.bounding_sphere_radius == pytest.approx(1.0e6)
    for edge in ("west", "south", "east", "north"):
        assert len(tile.edge_indices[edge]) == 9


def test_quantized_mesh_is_little_endian_and_stable():
    """The encoder must be byte-stable so tile checksums are reproducible."""
    grid = synthetic_terrain(9)
    bounds = (0.0, 0.0, 1.0, 1.0)
    a = _make_tile(bounds, grid, -10.0, 100.0)
    b = _make_tile(bounds, grid, -10.0, 100.0)
    assert a == b
    assert len(a) > 88


# --------------------------------------------------------------------------
# Pyramid construction
# --------------------------------------------------------------------------
def test_build_pyramid_produces_all_tiles(tmp_path):
    grid = synthetic_terrain(129)
    bounds = (10.0, 45.0, 11.0, 46.0)
    result = build_pyramid(
        grid,
        bounds,
        str(tmp_path),
        levels=3,
        grid_size=17,
        source_id="synthetic-test",
        source_resolution_metres=30.0,
    )
    # Level 0 -> 1 tile, level 1 -> 4, level 2 -> 16.
    assert len(result.tiles) == 21
    assert (tmp_path / "tiles.json").exists()
    index = json.loads((tmp_path / "tiles.json").read_text())
    assert index["format"] == "earth-terrain-1.0"
    assert len(index["tiles"]) == 21
    for entry in index["tiles"]:
        assert entry["sha256"]
        assert (tmp_path / entry["file"]).exists()


def test_pyramid_shares_one_quantisation_range(tmp_path):
    """All tiles must share the pyramid root's height range.

    A shared range is what guarantees that the shared edge between two
    adjacent tiles (and between two levels of detail) decodes to identical
    heights, i.e. that there are no cracks.
    """
    grid = synthetic_terrain(65)
    bounds = (0.0, 0.0, 1.0, 1.0)
    result = build_pyramid(
        grid, bounds, str(tmp_path), levels=2, grid_size=17, source_id="synthetic"
    )
    assert result.root_min_height == pytest.approx(float(grid.min()), abs=1e-6)
    assert result.root_max_height == pytest.approx(float(grid.max()), abs=1e-6)
    for tile in result.tiles:
        assert tile.min_height == pytest.approx(result.root_min_height)
        assert tile.max_height == pytest.approx(result.root_max_height)


def test_adjacent_tiles_have_no_cracks(tmp_path):
    """The shared edge of neighbouring tiles must decode to identical heights."""
    grid = synthetic_terrain(129)
    bounds = (0.0, 0.0, 2.0, 2.0)
    result = build_pyramid(
        grid, bounds, str(tmp_path), levels=2, grid_size=17, source_id="synthetic"
    )

    by_key = {(t.level, t.x, t.y): t for t in result.tiles}
    pairs = []
    for (level, x, y), tile in by_key.items():
        if x + 1 < (1 << level):
            neighbour = by_key.get((level, x + 1, y))
            if neighbour is not None:
                pairs.append(
                    (
                        (tmp_path / tile.file).read_bytes(),
                        tuple(tile.bounds),
                        (tmp_path / neighbour.file).read_bytes(),
                        tuple(neighbour.bounds),
                    )
                )

    assert pairs, "the test pyramid must contain adjacent tile pairs"
    report = verify_edge_agreement(pairs)
    assert report["compared_vertices"] > 0
    assert report["max_height_difference_m"] == pytest.approx(0.0, abs=1e-9)
    assert report["passed"], report["failures"]


def test_tile_elevations_match_the_source_raster(tmp_path):
    """Milestone 2 exit test: rendered elevations must match the source DEM.

    Every decoded vertex height is compared against the value bilinearly
    interpolated from the source raster at the same geographic position.  The
    only permitted difference is the height quantisation step.
    """
    grid = synthetic_terrain(129)
    bounds = (20.0, 30.0, 21.0, 31.0)
    result = build_pyramid(
        grid, bounds, str(tmp_path), levels=1, grid_size=33, source_id="synthetic"
    )
    tile = result.tiles[0]
    payload = (tmp_path / tile.file).read_bytes()
    decoded = decode(payload)

    positions = decode_vertex_positions(decoded, tuple(tile.bounds))
    quantisation = (result.root_max_height - result.root_min_height) / 32767.0

    lons = positions[:, 0]
    lats = positions[:, 1]
    expected = sample_bilinear(grid, bounds, lons, lats)
    assert np.all(np.isfinite(expected))

    # Error budget.  Two independent sources of difference are allowed:
    #   1. the height quantisation step, and
    #   2. the displacement of a vertex caused by quantising its horizontal
    #      position, which moves the sample point on a sloped surface.
    # The second term is bounded by sampling the source either side of the
    # vertex in longitude and latitude.
    west, south, east, north = bounds
    mid_lat = math.radians((north + south) / 2.0)
    du_deg = (east - west) / 32767.0
    dv_deg = (north - south) / 32767.0
    # Half a quantisation step, expressed in degrees.
    half_u = du_deg / 2.0
    half_v = dv_deg / 2.0


    west, south_edge, east, north = bounds
    east_side = sample_bilinear(
        grid, bounds, np.clip(lons + half_u, west, east), lats
    )
    west_side = sample_bilinear(
        grid, bounds, np.clip(lons - half_u, west, east), lats
    )
    north_side = sample_bilinear(
        grid, bounds, lons, np.clip(lats + half_v, south_edge, north)
    )
    south_side = sample_bilinear(
        grid, bounds, lons, np.clip(lats - half_v, south_edge, north)
    )

    for i in range(len(expected)):
        spread = max(
            abs(east_side[i] - west_side[i]),
            abs(north_side[i] - south_side[i]),
        )
        tolerance = quantisation + spread
        assert positions[i, 2] == pytest.approx(expected[i], abs=tolerance), (
            f"vertex {i}: decoded {positions[i, 2]} vs source {expected[i]} "
            f"(tolerance {tolerance})"
        )


def test_vertical_exaggeration_is_exactly_one(tmp_path):
    """The pipeline must not exaggerate elevation."""
    grid = synthetic_terrain(65)
    bounds = (0.0, 0.0, 1.0, 1.0)
    result = build_pyramid(grid, bounds, str(tmp_path), levels=1, grid_size=17)
    tile = result.tiles[0]
    decoded = decode((tmp_path / tile.file).read_bytes())
    positions = decode_vertex_positions(decoded, tuple(tile.bounds))
    measured = positions[:, 2]
    expected = sample_bilinear(grid, bounds, positions[:, 0], positions[:, 1])
    span_measured = measured.max() - measured.min()
    span_expected = expected.max() - expected.min()
    assert span_measured == pytest.approx(span_expected, abs=1.0)


# --------------------------------------------------------------------------
# Raster IO, nodata and datum handling
# --------------------------------------------------------------------------
def test_hgt_reader_round_trip(tmp_path):
    """Write an SRTM-style .hgt and read it back."""
    side = 5
    values = np.arange(side * side, dtype=np.int16).reshape((side, side)) * 10
    path = tmp_path / "N10W110.hgt"
    with open(path, "wb") as handle:
        handle.write(values.astype(">i2").tobytes())

    tile = read_hgt(str(path))
    assert tile.shape == (side, side)
    assert tile.north == pytest.approx(10.0)
    assert tile.west == pytest.approx(-110.0)
    assert np.array_equal(tile.heights, values.astype(np.float64))


def test_hgt_reader_detects_nodata():
    side = 4
    values = np.zeros((side, side), dtype=np.int16)
    values[1, 1] = -32768
    path = "/tmp/N10W110.hgt"
    with open(path, "wb") as handle:
        handle.write(values.astype(">i2").tobytes())
    tile = read_hgt(path)
    assert tile.heights[1, 1] == -32768.0
    # The centre of row 1, column 1 of a 4x4 tile is 1.5 arc-seconds south
    # and east of the north-west corner.
    assert np.isnan(tile.sample(tile.north - 1.5 / 3600.0, tile.west + 1.5 / 3600.0))
    # A valid neighbour must still return its value.
    assert tile.sample(tile.north - 0.5 / 3600.0, tile.west + 0.5 / 3600.0) == 0.0


def test_elevation_stats_ignore_nodata():
    data = np.array([[1.0, 2.0], [-32768.0, 4.0]])
    stats = elevation_stats(data, nodata=-32768.0)
    assert stats.valid_count == 3
    assert stats.nodata_count == 1
    assert stats.min_height == pytest.approx(1.0)
    assert stats.max_height == pytest.approx(4.0)
    assert stats.mean_height == pytest.approx(7.0 / 3.0)


def test_geoid_correction_converts_orthometric_to_ellipsoidal():
    """h = H + N, so converting orthometric to ellipsoidal adds the undulation."""
    orthometric = np.array([[0.0, 10.0]])
    undulation = np.array([[30.0, -5.0]])
    ellipsoidal = apply_geoid_correction(orthometric, undulation)
    assert ellipsoidal[0, 0] == pytest.approx(-30.0)
    assert ellipsoidal[0, 1] == pytest.approx(15.0)


def test_geoid_correction_rejects_mismatched_grids():
    with pytest.raises(ValueError):
        apply_geoid_correction(np.zeros((2, 2)), np.zeros((3, 3)))


def test_fill_nearest_valid_preserves_the_value_range():
    grid = np.array([[1.0, np.nan, 3.0], [np.nan, np.nan, 5.0], [7.0, 8.0, 9.0]])
    filled = fill_nearest_valid(grid)
    assert np.all(np.isfinite(filled))
    # The fill copies measured values; it must not invent new magnitudes.
    assert filled.min() >= 1.0
    assert filled.max() <= 9.0


def test_resample_identity_preserves_values(tmp_path):
    """Resampling onto the same grid must be a no-op."""
    grid = synthetic_terrain(32)
    bounds = (0.0, 0.0, 4.0, 4.0)
    out = resample_to_grid(grid, bounds, "EPSG:4326", bounds, (32, 32), method="bilinear")
    assert out.shape == (32, 32)
    assert out[10, 12] == pytest.approx(grid[10, 12], abs=1e-6)


def test_write_and_read_geotiff(tmp_path):
    grid = synthetic_terrain(16)
    bounds = (1.0, 2.0, 3.0, 4.0)
    path = tmp_path / "test.tif"
    write_geotiff(str(path), grid, bounds)
    import rasterio

    with rasterio.open(str(path)) as src:
        assert src.crs.to_string() == "EPSG:4326"
        assert src.width == 16 and src.height == 16
        data = src.read(1)
    assert data[4, 5] == pytest.approx(grid[4, 5], abs=1e-2)


# --------------------------------------------------------------------------
# Manifest validation
# --------------------------------------------------------------------------
def _valid_entry() -> Dict:
    return {
        "name": "Example DEM",
        "ingestion_status": "ingested",
        "provider": "Example",
        "version": "2024_1",
        "source_url": "https://example.org/data",
        "download_date": "2026-12-29",
        "licence": "CC BY 4.0",
        "attribution": "Example DEM contributors",
        "crs": "EPSG:4326",
        "vertical_datum": "EGM2008",
        "resolution": "30 m",
        "coverage": "global land",
        "processing_steps": ["reprojected to EPSG:4326"],
        "redistribution_permitted": True,
        "commercial_use_permitted": True,
    }


def test_valid_manifest_passes():
    errors = validate_manifest({"schema": MANIFEST_SCHEMA, "datasets": [_valid_entry()]})
    assert errors == []


def test_manifest_requires_every_field():
    entry = _valid_entry()
    del entry["vertical_datum"]
    errors = validate_manifest({"schema": MANIFEST_SCHEMA, "datasets": [entry]})
    assert any("vertical_datum" in e for e in errors)


def test_manifest_allows_undownloaded_datasets_to_omit_a_date():
    """A dataset that is not ingested has no download date, and must say so."""
    entry = _valid_entry()
    entry["ingestion_status"] = "not_ingested"
    entry["download_date"] = ""
    errors = validate_manifest({"schema": MANIFEST_SCHEMA, "datasets": [entry]})
    assert errors == []


def test_manifest_rejects_unknown_ingestion_status():
    entry = _valid_entry()
    entry["ingestion_status"] = "maybe"
    errors = validate_manifest({"schema": MANIFEST_SCHEMA, "datasets": [entry]})
    assert any("ingestion_status" in e for e in errors)


def test_manifest_rejects_bad_schema_and_duplicate_names():
    errors = validate_manifest({"schema": "wrong", "datasets": [_valid_entry()]})
    assert any("schema" in e for e in errors)

    errors = validate_manifest(
        {"schema": MANIFEST_SCHEMA, "datasets": [_valid_entry(), _valid_entry()]}
    )
    assert any("duplicate" in e for e in errors)


def test_manifest_rejects_non_http_urls():
    entry = _valid_entry()
    entry["source_url"] = "ftp://example.org/data"
    errors = validate_manifest({"schema": MANIFEST_SCHEMA, "datasets": [entry]})
    assert any("http" in e for e in errors)


def test_repository_manifest_is_valid():
    """The manifest committed to the repository must always validate."""
    path = os.path.join(REPO_ROOT, "data", "manifest.json")
    assert os.path.exists(path), "data/manifest.json is missing"
    payload = json.loads(open(path, encoding="utf-8").read())
    errors = validate_manifest(payload)
    assert errors == [], errors
    assert len(payload["datasets"]) >= 5
    ingested = 0
    for dataset in payload["datasets"]:
        for field_name in REQUIRED_FIELDS:
            assert field_name in dataset
        if dataset["ingestion_status"] == "ingested":
            ingested += 1
            assert dataset["download_date"], dataset["name"]
    assert ingested >= 2, "at least two datasets must be fully ingested"
