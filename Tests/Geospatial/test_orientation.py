"""Tests that the pipeline keeps every raster in the same orientation.

The whole pipeline uses one convention: ``grid[row, col]`` has row 0 at the
**northern** edge and column 0 at the **western** edge.  A vertical
inversion anywhere in the chain silently puts the ocean where the Sahara
should be, and nothing else in the suite would notice, so the convention is
pinned here at every stage and end to end on the shipped packs.
"""

from __future__ import annotations

import gzip
import math
import os

import numpy as np
import pytest

from earthpy import quantized_mesh
from earthpy.demio import read_geotiff_north_up, write_geotiff
from earthpy.tiling import GeographicTilingScheme
from earthpy.vectors import rasterize_features

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(
    os.path.abspath(__file__))))
DATA_DIR = os.path.join(REPO_ROOT, "data")
PACK_DIR = os.path.join(DATA_DIR, "pack")
BASE_DIR = os.path.join(DATA_DIR, "base")

rasterio = pytest.importorskip("rasterio")
shapefile = pytest.importorskip("shapefile")


# ----------------------------------------------------------------------
# The raster writers and readers
# ----------------------------------------------------------------------
def test_write_geotiff_produces_a_north_up_transform(tmp_path):
    path = str(tmp_path / "north_up.tif")

    # A grid whose northern row is 1 and whose southern row is 2.
    grid = np.array([[1.0, 1.0], [2.0, 2.0]], dtype=np.float32)
    write_geotiff(path, grid, (-180.0, -90.0, 180.0, 90.0), nodata=None)

    with rasterio.open(path) as source:
        transform = source.transform
        bounds = source.bounds

    # A north-up transform has a negative e and puts the origin at the north.
    assert transform.e < 0.0
    assert abs(transform.f - 90.0) < 1e-9
    assert abs(bounds.bottom + 90.0) < 1e-9
    assert abs(bounds.top - 90.0) < 1e-9


def test_read_geotiff_north_up_round_trips_a_north_up_grid(tmp_path):
    path = str(tmp_path / "grid.tif")

    grid = np.array([[1.0, 2.0], [3.0, 4.0]], dtype=np.float32)
    write_geotiff(path, grid, (-180.0, -90.0, 180.0, 90.0), nodata=None)

    read, meta = read_geotiff_north_up(path)
    assert meta["flipped_to_north_up"] is False
    assert np.array_equal(read, grid)


def test_read_geotiff_north_up_flips_a_south_up_raster(tmp_path):
    """A raster written with a south-up transform must still read north-up."""
    path = str(tmp_path / "south_up.tif")

    grid = np.array([[1.0, 2.0], [3.0, 4.0]], dtype=np.float32)

    from rasterio.transform import from_bounds

    transform = from_bounds(-180.0, 90.0, 180.0, -90.0, 2, 2)
    with rasterio.open(path, "w", driver="GTiff", height=2, width=2, count=1,
                       dtype="float32", crs="EPSG:4326", transform=transform) as dst:
        dst.write(grid, 1)

    read, meta = read_geotiff_north_up(path)
    assert meta["flipped_to_north_up"] is True
    assert np.array_equal(read, np.flipud(grid))


# ----------------------------------------------------------------------
# The vector rasteriser
# ----------------------------------------------------------------------
def test_rasterize_features_places_a_polygon_at_the_right_row():
    """A polygon at 45 N must land above a polygon at 45 S."""
    from shapely.geometry import box

    class Feature:
        def __init__(self, geometry):
            self.geometry = geometry

    north = Feature(box(0.0, 44.0, 1.0, 46.0))
    south = Feature(box(0.0, -46.0, 1.0, -44.0))

    grid = rasterize_features(
        [north, south], (-180.0, -90.0, 180.0, 90.0), (720, 1440), value=1.0)

    assert grid.shape == (720, 1440)

    # Row 0 is the northern edge, so 45 N is near the top and 45 S near the
    # bottom.
    north_row = int(round((90.0 - 45.0) / 0.25))
    south_row = int(round((90.0 - (-45.0)) / 0.25))

    assert grid[north_row, 720] == 1.0
    assert grid[south_row, 720] == 1.0
    assert grid[0, 720] == 0.0
    assert grid[719, 720] == 0.0


# ----------------------------------------------------------------------
# The shipped base layer
# ----------------------------------------------------------------------
@pytest.fixture(scope="module")
def base_surface():
    path = os.path.join(BASE_DIR, "base_surface.tif")
    if not os.path.isfile(path):
        pytest.skip("the global base has not been built")

    grid, meta = read_geotiff_north_up(path)
    return grid, meta


def test_the_base_surface_is_north_up(base_surface):
    grid, meta = base_surface

    assert meta["flipped_to_north_up"] is False
    assert grid.shape == (720, 1440)

    # The Arctic Ocean is deep and the Antarctic landmass is at the base
    # level, so the northern rows must be negative and the southern rows
    # must not be.
    column = 720  # longitude 0
    assert grid[0, column] < 0.0
    assert grid[719, column] == 0.0


# ----------------------------------------------------------------------
# The shipped packs, checked against real geography
# ----------------------------------------------------------------------
def _terrain_height(level, latitude, longitude):
    scheme = GeographicTilingScheme()
    tile = scheme.tile_for_point(latitude, longitude, level)

    path = os.path.join(PACK_DIR, "terrain", str(level), str(tile.x),
                         f"{tile.y}.terrain")
    if not os.path.isfile(path):
        return None

    with open(path, "rb") as handle:
        payload = handle.read()

    decoded = quantized_mesh.decode_payload(payload)
    west, south, east, north = scheme.rectangle(tile)

    best = None
    for index in range(decoded.vertex_count):
        u = decoded.u[index] / 32767.0
        v = decoded.v[index] / 32767.0
        vertex_lon = west + (east - west) * u
        vertex_lat = south + (north - south) * v
        distance = ((vertex_lat - latitude) ** 2
                    + ((vertex_lon - longitude)
                       * math.cos(math.radians(latitude))) ** 2)
        if best is None or distance < best[0]:
            best = (distance, index)

    quantised = decoded.heights[best[1]]
    span = decoded.maximum_height - decoded.minimum_height
    return decoded.minimum_height + span * quantised / 32767.0


@pytest.mark.parametrize("latitude,longitude,expect_ocean", [
    (0.0, -140.0, True),    # the middle of the Pacific
    (85.0, 0.0, True),      # the Arctic Ocean
    (-30.0, -30.0, True),   # the South Atlantic
    (23.0, 13.0, False),    # the Sahara
    (-3.0, -60.0, False),   # the Amazon basin
    (65.0, 100.0, False),   # Siberia
    (-78.0, 0.0, False),    # the Antarctic landmass
])
def test_the_terrain_pack_is_geographically_correct(latitude, longitude,
                                                     expect_ocean):
    """The ocean must be below sea level and the land at or above it.

    This is the end-to-end guard against a vertical inversion anywhere in
    the base-building or tiling chain.
    """
    height = _terrain_height(4, latitude, longitude)
    if height is None:
        pytest.skip("the terrain pack has not been built")

    if expect_ocean:
        assert height < 0.0, (
            f"the position {latitude}, {longitude} is ocean but the terrain "
            f"is at {height} m"
        )
    else:
        assert height >= 0.0, (
            f"the position {latitude}, {longitude} is land but the terrain "
            f"is at {height} m"
        )


def test_the_terrain_pack_decodes_from_the_shipped_bytes():
    """The shipped tiles are gzipped, and the decoder must handle that."""
    path = os.path.join(PACK_DIR, "terrain", "0", "0", "0.terrain")
    if not os.path.isfile(path):
        pytest.skip("the terrain pack has not been built")

    with open(path, "rb") as handle:
        payload = handle.read()

    assert payload[:2] == b"\x1f\x8b", "the shipped tile is not gzipped"

    decoded = quantized_mesh.decode_payload(payload)
    assert decoded.vertex_count == 1089
    assert decoded.triangle_count == 2048

    # The decoder must agree with the plain decoder on the raw bytes.
    raw = gzip.decompress(payload)
    plain = quantized_mesh.decode(raw)
    assert plain.u == decoded.u
    assert plain.v == decoded.v
    assert plain.heights == decoded.heights
    assert plain.indices == decoded.indices
