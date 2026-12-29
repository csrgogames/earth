"""Tests for the land-cover class pack.

The pack is a categorical raster, not an elevation raster: the class value at
a cell must be read exactly, and the runtime PNG must agree with the
GeoTIFF that the pipeline wrote.
"""

from __future__ import annotations

import json
import os

import numpy as np
import pytest

from earthpy.landcover_pack import (
    CLASS_DESERT,
    CLASS_NAMES,
    CLASS_OCEAN,
    CLASS_UNKNOWN,
    read_landcover_pack,
)


DATA_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(
    os.path.abspath(__file__)))), "data")
PACK_DIR = os.path.join(DATA_DIR, "pack", "landcover")


# ----------------------------------------------------------------------
# The class table
# ----------------------------------------------------------------------
def test_class_names_are_contiguous():
    """Every class value has a name and there are no gaps in the table."""
    values = sorted(int(key) for key in CLASS_NAMES)
    assert values == list(range(0, len(values))), (
        f"the class table has gaps: {values}"
    )


def test_class_names_are_unique():
    assert len(set(CLASS_NAMES.values())) == len(CLASS_NAMES)


def test_the_unknown_class_is_zero():
    """Zero is the unknown class so that an unreadable cell is detectable."""
    assert CLASS_UNKNOWN == 0
    assert CLASS_NAMES[CLASS_UNKNOWN] == "unknown"


# ----------------------------------------------------------------------
# The shipped pack
# ----------------------------------------------------------------------
@pytest.fixture(scope="module")
def shipped_pack():
    if not os.path.isdir(PACK_DIR):
        pytest.skip("the land-cover pack has not been built")

    return read_landcover_pack(PACK_DIR)


def test_the_pack_has_the_expected_grid(shipped_pack):
    assert shipped_pack["width"] == 1440
    assert shipped_pack["height"] == 720
    assert shipped_pack["bounds"] == (-180.0, -90.0, 180.0, 90.0)
    assert shipped_pack["resolution_degrees"] == 0.25


def test_the_class_counts_add_up(shipped_pack):
    counts = shipped_pack["class_counts"]
    assert sum(counts.values()) == shipped_pack["width"] * shipped_pack["height"]


def test_the_provenance_counts_match_the_raster(shipped_pack):
    """The provenance file must not drift away from the data it describes."""
    observed = shipped_pack.get("observed_class_counts")
    if observed is None:
        pytest.skip("rasterio is not available")

    assert observed == shipped_pack["class_counts"]


def test_ocean_is_the_largest_class(shipped_pack):
    counts = shipped_pack["class_counts"]
    assert counts["ocean"] == max(counts.values())
    assert counts["ocean"] > 600000


def test_the_provenance_names_every_source(shipped_pack):
    provenance = shipped_pack["provenance"]
    assert provenance["sources"], "the pack has no recorded sources"
    for source in provenance["sources"]:
        assert source["provider"]
        assert source["licence"]
        assert source["layer"]


def test_the_provenance_states_its_limitations(shipped_pack):
    limitations = shipped_pack["provenance"]["limitations"]
    assert limitations, "the pack does not state its limitations"
    joined = " ".join(limitations).lower()
    assert "worldcover" in joined, "the pack does not name the intended 10 m source"


def test_the_provenance_records_the_real_source(shipped_pack):
    provenance = shipped_pack["provenance"]
    layers = {source["layer"] for source in provenance["sources"]}
    assert any(layer.startswith("ne_10m_") for layer in layers), (
        "the pack is not built from Natural Earth layers"
    )


def test_the_runtime_png_agrees_with_the_geotiff(shipped_pack):
    """The runtime raster the client reads must match the source raster."""
    rasterio = pytest.importorskip("rasterio")
    from PIL import Image

    tif_path = shipped_pack["raster_path"]
    png_path = shipped_pack["png_path"]

    if not (os.path.isfile(tif_path) and os.path.isfile(png_path)):
        pytest.skip("the pack raster is missing")

    with rasterio.open(tif_path) as source:
        expected = source.read(1)
        transform = source.transform

    image = Image.open(png_path)
    actual = np.array(image)

    assert actual.shape == expected.shape, (
        f"the runtime raster is {actual.shape}, the source raster is {expected.shape}"
    )

    # Both rasters are north-up, so they must be identical.
    assert np.array_equal(actual.astype(np.int32), expected.astype(np.int32)), (
        "the runtime raster and the source raster disagree"
    )

    # The transform must be a plain north-up 0.25 degree grid.
    assert abs(transform.a - 0.25) < 1e-9
    assert abs(transform.e + 0.25) < 1e-9
    assert abs(transform.f - 90.0) < 1e-9


def test_the_raster_is_north_up(shipped_pack):
    """Row 0 must be the northern edge.

    The Unity runtime samples the raster with

        v = (latitude + 90) / 180
        y = floor(v * height)

    and reads ``GetPixel(x, y)``, whose y axis starts at the bottom of the
    texture.  That is only correct when the image is stored north-up, so
    this test pins the orientation that the runtime depends on.
    """
    rasterio = pytest.importorskip("rasterio")
    from PIL import Image

    png_path = shipped_pack["png_path"]
    if not os.path.isfile(png_path):
        pytest.skip("the pack raster is missing")

    png = np.array(Image.open(png_path))
    height, width = png.shape

    def column(lon):
        return int((lon + 180.0) / 0.25) % width

    def row(latitude):
        return int(round((90.0 - latitude) / 0.25)) % height

    # The Arctic Ocean must read as ocean at the top of the image, and the
    # Sahara as desert well below it.
    assert int(png[row(85.0), column(0.0)]) == CLASS_OCEAN
    assert int(png[row(23.0), column(5.0)]) == CLASS_DESERT
    assert int(png[row(0.0), column(-140.0)]) == CLASS_OCEAN

    # The bottom of the image is the southern hemisphere.
    assert int(png[row(-85.0), column(0.0)]) != CLASS_OCEAN


def test_the_pack_provenance_file_is_valid_json():
    path = os.path.join(PACK_DIR, "landcover.json")
    if not os.path.isfile(path):
        pytest.skip("the pack provenance file is missing")

    with open(path, "r", encoding="utf-8") as handle:
        document = json.load(handle)

    assert document["format"] == "earth-landcover-pack/1"
    assert document["crs"] == "EPSG:4326"
    assert document["resolution_degrees"] == 0.25
    assert document["sources"]


def test_the_ocean_class_is_the_ocean():
    """A sanity check that the class constants agree with the table."""
    assert CLASS_NAMES[CLASS_OCEAN] == "ocean"
