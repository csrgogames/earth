"""Tests for the terrain, imagery and hydrology pack builders."""

from __future__ import annotations

import gzip
import json
import os

import numpy as np
import pytest

from earthpy import quantized_mesh
from earthpy.hydrology import (
    KIND_LAKE,
    KIND_RIVER,
    HydrologyFeature,
    HydrologyTile,
    decode_tile,
    encode_tile,
)
from earthpy.tiling import GeographicTilingScheme, TileId
from earthpy.terrain_pack import (
    _sample_bilinear,
    build_terrain_pack,
    decode_pack_tile,
    verify_pack_edges,
    write_layer_json,
)


# --------------------------------------------------------------------------
# Fixtures
# --------------------------------------------------------------------------
def _write_surface(path, values, bounds=(-180.0, -90.0, 180.0, 90.0), nodata=None):
    import rasterio
    from rasterio.transform import from_bounds

    rows, cols = values.shape
    transform = from_bounds(*bounds, cols, rows)
    with rasterio.open(
        path,
        "w",
        driver="GTiff",
        height=rows,
        width=cols,
        count=1,
        dtype="float32",
        crs="EPSG:4326",
        transform=transform,
        nodata=nodata,
    ) as dst:
        dst.write(values.astype("float32"), 1)
    return str(path)


@pytest.fixture()
def synthetic_surface(tmp_path):
    """A smooth, deterministic global surface with a known latitude ramp."""
    rows, cols = 180, 360
    lats = np.linspace(90.0, -90.0, rows)[:, None]
    lons = np.linspace(-180.0, 180.0, cols)[None, :]
    values = (
        1000.0 * np.sin(np.radians(lats)) + 0.5 * lons + 3.0 * np.cos(
            np.radians(3.0 * lons)
        )
    )
    values = np.broadcast_to(values, (rows, cols)).copy()
    return _write_surface(tmp_path / "surface.tif", values)


# --------------------------------------------------------------------------
# Sampling
# --------------------------------------------------------------------------
def test_sample_bilinear_matches_node_values():
    grid = np.array([[10.0, 20.0], [30.0, 40.0]], dtype=np.float64)
    bounds = (-180.0, -90.0, 180.0, 90.0)
    lats = np.array([[90.0, 90.0], [-90.0, -90.0]])
    lons = np.array([[-180.0, 180.0], [-180.0, 180.0]])

    values = _sample_bilinear(grid, bounds, lats, lons)

    assert values[0, 0] == pytest.approx(10.0)
    assert values[0, 1] == pytest.approx(20.0)
    assert values[1, 0] == pytest.approx(30.0)
    assert values[1, 1] == pytest.approx(40.0)


def test_sample_bilinear_interpolates_midpoint():
    grid = np.array([[0.0, 100.0], [0.0, 100.0]], dtype=np.float64)
    bounds = (-180.0, -90.0, 180.0, 90.0)
    lats = np.array([[0.0]])
    lons = np.array([[0.0]])

    values = _sample_bilinear(grid, bounds, lats, lons)

    assert values[0, 0] == pytest.approx(50.0)


def test_sample_bilinear_clamps_outside_raster():
    grid = np.array([[0.0, 100.0], [0.0, 100.0]], dtype=np.float64)
    bounds = (-180.0, -90.0, 180.0, 90.0)
    lats = np.array([[95.0]])
    lons = np.array([[-200.0]])

    values = _sample_bilinear(grid, bounds, lats, lons)

    assert values[0, 0] == pytest.approx(0.0)


# --------------------------------------------------------------------------
# Terrain pack
# --------------------------------------------------------------------------
def test_build_terrain_pack_writes_expected_tiles(tmp_path, synthetic_surface):
    out = str(tmp_path / "pack")

    result = build_terrain_pack(
        synthetic_surface,
        out,
        max_level=2,
        grid_size=17,
        source_dataset="synthetic",
        source_resolution="1 degree",
    )

    # Level 0 has 2 tiles, level 1 has 8, level 2 has 32.
    assert len(result.tiles) == 42
    assert result.levels == [0, 1, 2]

    for record in result.tiles:
        assert os.path.exists(os.path.join(out, record.path))
        assert record.byte_size > 0
        assert record.source_dataset == "synthetic"


def test_build_terrain_pack_tile_decodes_to_valid_mesh(tmp_path, synthetic_surface):
    out = str(tmp_path / "pack")
    build_terrain_pack(synthetic_surface, out, max_level=1, grid_size=17)

    tile = decode_pack_tile(os.path.join(out, "1", "3", "1.terrain"))

    assert tile.vertex_count == 17 * 17
    assert tile.triangle_count == 16 * 16 * 2
    assert min(tile.heights) >= 0
    assert max(tile.heights) <= 32767
    assert len(tile.edge_indices["west"]) == 17
    assert len(tile.edge_indices["south"]) == 17
    assert len(tile.edge_indices["east"]) == 17
    assert len(tile.edge_indices["north"]) == 17


def test_edge_lists_are_on_the_correct_geographic_side(tmp_path, synthetic_surface):
    """The south list must sit on the southern edge and north on the northern."""
    out = str(tmp_path / "pack")
    build_terrain_pack(synthetic_surface, out, max_level=1, grid_size=17)

    tile = decode_pack_tile(os.path.join(out, "1", "3", "1.terrain"))
    bounds = GeographicTilingScheme.rectangle(TileId(1, 3, 1))

    west = tile.edge_indices["west"]
    east = tile.edge_indices["east"]
    south = tile.edge_indices["south"]
    north = tile.edge_indices["north"]

    def longitude(index):
        return quantized_mesh._dequantize(
            tile.u[index], bounds[0], bounds[2], quantized_mesh.U_MAX
        )

    def latitude(index):
        return quantized_mesh._dequantize(
            tile.v[index], bounds[1], bounds[3], quantized_mesh.V_MAX
        )

    assert longitude(west[0]) == pytest.approx(bounds[0], abs=1e-6)
    assert longitude(east[0]) == pytest.approx(bounds[2], abs=1e-6)
    assert latitude(south[0]) == pytest.approx(bounds[1], abs=1e-6)
    assert latitude(north[0]) == pytest.approx(bounds[3], abs=1e-6)


def test_pack_has_no_horizontal_seam(tmp_path, synthetic_surface):
    out = str(tmp_path / "pack")
    build_terrain_pack(synthetic_surface, out, max_level=2, grid_size=17)

    report = verify_pack_edges(out, 2, max_pairs=64)

    assert report["horizontal_pairs_checked"] > 0
    assert report["max_horizontal_difference_metres"] == 0.0


def test_pack_has_no_vertical_seam(tmp_path, synthetic_surface):
    out = str(tmp_path / "pack")
    build_terrain_pack(synthetic_surface, out, max_level=2, grid_size=17)

    report = verify_pack_edges(out, 2, max_pairs=64)

    assert report["vertical_pairs_checked"] > 0
    assert report["max_vertical_difference_metres"] == 0.0


def test_pack_heights_match_the_source_raster(tmp_path, synthetic_surface):
    """Decoded tile heights must agree with the source within quantisation error."""
    from earthpy.demio import read_geotiff

    out = str(tmp_path / "pack")
    build_terrain_pack(synthetic_surface, out, max_level=1, grid_size=33)

    grid, meta = read_geotiff(synthetic_surface)
    bounds = GeographicTilingScheme.rectangle(TileId(1, 3, 1))
    tile = decode_pack_tile(os.path.join(out, "1", "3", "1.terrain"))

    positions = quantized_mesh.decode_vertex_positions(tile, bounds)

    # Sample the source at exactly the same geographic positions.
    sampled = _sample_bilinear(
        np.asarray(grid, dtype=np.float64),
        tuple(meta["bounds"]),
        positions[:, 1],
        positions[:, 0],
    )

    height_range = tile.maximum_height - tile.minimum_height
    tolerance = height_range / quantized_mesh.H_MAX + 1e-6

    assert np.max(np.abs(positions[:, 2] - sampled)) <= tolerance


def test_pack_uses_one_shared_quantisation_range(tmp_path, synthetic_surface):
    """A shared range is what makes the seams crack-free."""
    out = str(tmp_path / "pack")
    result = build_terrain_pack(synthetic_surface, out, max_level=2, grid_size=17)

    ranges = {
        (record.minimum_height, record.maximum_height) for record in result.tiles
    }
    assert len(ranges) == 1


def test_pack_index_and_layer_json(tmp_path, synthetic_surface):
    out = str(tmp_path / "pack")
    build_terrain_pack(synthetic_surface, out, max_level=1, grid_size=17)
    write_layer_json(out, version="1.2.3", available_levels=[0, 1])

    with open(os.path.join(out, "tiles.json"), encoding="utf-8") as handle:
        index = json.load(handle)
    assert index["format"] == "earth-terrain-pack/1"
    assert index["tile_count"] == 10
    assert index["grid_size"] == 17

    with open(os.path.join(out, "layer.json"), encoding="utf-8") as handle:
        layer = json.load(handle)
    assert layer["scheme"] == "Geographic"
    assert layer["tileUrlTemplate"] == "{z}/{x}/{y}.terrain"
    assert layer["availableLevels"] == [0, 1]


def test_pack_tiles_are_gzip_compressed_by_default(tmp_path, synthetic_surface):
    out = str(tmp_path / "pack")
    build_terrain_pack(synthetic_surface, out, max_level=0, grid_size=17)

    with open(os.path.join(out, "0", "0", "0.terrain"), "rb") as handle:
        raw = handle.read()

    assert raw[:2] == b"\x1f\x8b"
    assert quantized_mesh.decode(gzip.decompress(raw)).vertex_count == 17 * 17


def test_region_limited_pack_only_covers_the_region(tmp_path, synthetic_surface):
    out = str(tmp_path / "pack")
    result = build_terrain_pack(
        synthetic_surface,
        out,
        max_level=2,
        grid_size=17,
        region=(-10.0, -10.0, 10.0, 10.0),
    )

    for record in result.tiles:
        # Every produced tile must intersect the requested region.
        assert record.east >= -10.0 - 1e-9
        assert record.west <= 10.0 + 1e-9
        assert record.north >= -10.0 - 1e-9
        assert record.south <= 10.0 + 1e-9

    # The region is far smaller than the globe, so only a handful of the
    # tiles that a full level would contain are produced.
    assert len(result.tiles) < 42


# --------------------------------------------------------------------------
# Hydrology
# --------------------------------------------------------------------------
def test_hydrology_tile_round_trips():
    tile = HydrologyTile(
        3,
        4,
        5,
        [
            HydrologyFeature(KIND_RIVER, 2, "Nile", [(30.0, 25.0), (31.0, 26.0)]),
            HydrologyFeature(
                KIND_LAKE, 5, "Victoria", [(31.0, 26.0), (32.0, 26.0), (31.5, 27.0)]
            ),
        ],
    )

    decoded = decode_tile(encode_tile(tile))

    assert len(decoded.features) == 2
    assert decoded.features[0].kind == KIND_RIVER
    assert decoded.features[0].name == "Nile"
    assert decoded.features[0].vertices == [(30.0, 25.0), (31.0, 26.0)]
    assert decoded.features[1].kind == KIND_LAKE
    assert decoded.features[1].vertices[2] == (31.5, 27.0)


def test_hydrology_tile_rejects_foreign_payload():
    with pytest.raises(ValueError):
        decode_tile(b"NOTAHYDR")


def test_hydrology_clip_polygon_to_box():
    from earthpy.hydrology import _clip_polygon

    feature = HydrologyFeature(
        KIND_LAKE, 0, "", [(-10.0, -10.0), (10.0, -10.0), (10.0, 10.0), (-10.0, 10.0)]
    )
    clipped = _clip_polygon(feature, (0.0, 0.0, 5.0, 5.0))

    assert clipped is not None
    lons = [v[0] for v in clipped.vertices]
    lats = [v[1] for v in clipped.vertices]
    assert min(lons) >= -1e-9
    assert max(lons) <= 5.0 + 1e-9
    assert min(lats) >= -1e-9
    assert max(lats) <= 5.0 + 1e-9


def test_hydrology_clip_line_drops_outside_vertices():
    from earthpy.hydrology import _clip_to_box

    feature = HydrologyFeature(
        KIND_RIVER, 0, "", [(-50.0, 0.0), (0.0, 0.0), (5.0, 0.0), (50.0, 0.0)]
    )
    clipped = _clip_to_box(feature, (-1.0, -1.0, 10.0, 1.0))

    assert clipped is not None
    assert clipped.vertices == [(0.0, 0.0), (5.0, 0.0)]


def test_hydrology_bbox_intersection():
    from earthpy.hydrology import _intersects

    a = (0.0, 0.0, 10.0, 10.0)
    assert _intersects(a, (5.0, 5.0, 15.0, 15.0))
    assert not _intersects(a, (20.0, 20.0, 30.0, 30.0))
