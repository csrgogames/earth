"""Land-cover class pack generation.

Builds a globally complete land-cover *class* raster from the real Natural
Earth 1:10m layers that are available offline:

* ``ne_10m_ocean.shp``                  -> water
* ``ne_10m_lakes.shp``                  -> inland water
* ``ne_10m_glaciated_areas.shp``        -> ice and glaciers
* ``ne_10m_antarctic_ice_shelves_polys`` -> ice shelves
* ``ne_10m_geography_regions_polys.shp`` -> deserts, mountain ranges, plateaus,
  plains, tundra, wetlands, lowlands and generic vegetated regions

The result is a coarse but genuinely sourced classification.  It is **not** a
10 m land-cover product: ESA WorldCover is the intended source for that and
is recorded in the data manifest as not yet ingested, because the provider
requires an account that is not available in the build environment.

Every class value carries its source layer so that the runtime can state the
provenance of the vegetation under the player.
"""

from __future__ import annotations

import json
import os
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Tuple

import numpy as np

from .demio import write_geotiff
from .vectors import read_shapefile, rasterize_features

#: Land-cover class identifiers.  These values are part of the pack format.
CLASS_UNKNOWN = 0
CLASS_OCEAN = 1
CLASS_INLAND_WATER = 2
CLASS_ICE = 3
CLASS_DESERT = 4
CLASS_MOUNTAIN = 5
CLASS_TUNDRA = 6
CLASS_PLAIN = 7
CLASS_PLATEAU = 8
CLASS_LOWLAND = 9
CLASS_WETLAND = 10
CLASS_VALLEY = 11
CLASS_FOOTHILLS = 12
CLASS_VEGETATED = 13

CLASS_NAMES = {
    CLASS_UNKNOWN: "unknown",
    CLASS_OCEAN: "ocean",
    CLASS_INLAND_WATER: "inland water",
    CLASS_ICE: "ice and glacier",
    CLASS_DESERT: "desert",
    CLASS_MOUNTAIN: "mountain range",
    CLASS_TUNDRA: "tundra",
    CLASS_PLAIN: "plain and grassland",
    CLASS_PLATEAU: "plateau",
    CLASS_LOWLAND: "lowland",
    CLASS_WETLAND: "wetland",
    CLASS_VALLEY: "valley",
    CLASS_FOOTHILLS: "foothills",
    CLASS_VEGETATED: "vegetated region",
}

#: Natural Earth FEATURECLA values mapped to EARTH land-cover classes.
REGION_CLASSES = {
    "Desert": CLASS_DESERT,
    "Range/mtn": CLASS_MOUNTAIN,
    "Tundra": CLASS_TUNDRA,
    "Plain": CLASS_PLAIN,
    "Plateau": CLASS_PLATEAU,
    "Lowland": CLASS_LOWLAND,
    "Wetlands": CLASS_WETLAND,
    "Valley": CLASS_VALLEY,
    "Gorge": CLASS_VALLEY,
    "Foothills": CLASS_FOOTHILLS,
    "Basin": CLASS_LOWLAND,
    "Depression": CLASS_LOWLAND,
    "Ridge": CLASS_FOOTHILLS,
    "Canyon": CLASS_VALLEY,
    "Coast": CLASS_LOWLAND,
    "Delta": CLASS_WETLAND,
    "Geoarea": CLASS_VEGETATED,
    "Lowlands": CLASS_LOWLAND,
}


@dataclass
class LandCoverPackResult:
    output_directory: str
    raster_path: str
    index_path: str
    class_counts: Dict[str, int] = field(default_factory=dict)
    width: int = 0
    height: int = 0
    resolution_degrees: float = 0.0

    def to_dict(self) -> Dict:
        return {
            "output_directory": self.output_directory,
            "raster_path": self.raster_path,
            "index_path": self.index_path,
            "width": self.width,
            "height": self.height,
            "resolution_degrees": self.resolution_degrees,
            "class_counts": self.class_counts,
        }


def _natural_earth_path(ne_dir: str, filename: str) -> str:
    for sub in ("10m_physical", "10m_geography_regions_polys", ""):
        candidate = os.path.join(ne_dir, sub, filename) if sub else \
            os.path.join(ne_dir, filename)
        if os.path.exists(candidate):
            return candidate
    raise FileNotFoundError(filename)


def _rasterize(path: str, bounds: Tuple[float, float, float, float],
               size: Tuple[int, int], value: int) -> np.ndarray:
    features = read_shapefile(path)
    if not features:
        return np.zeros(size, dtype=np.uint8)

    mask = rasterize_features(features, bounds, size, value=float(value),
                              dtype="uint8")
    return mask.astype(np.uint8)


def build_landcover_pack(
    natural_earth_dir: str,
    output_directory: str,
    resolution_degrees: float = 0.25,
    bounds: Tuple[float, float, float, float] = (-180.0, -90.0, 180.0, 90.0),
) -> LandCoverPackResult:
    """Rasterise the real Natural Earth land-cover layers into a class grid."""
    os.makedirs(output_directory, exist_ok=True)

    width = int(round((bounds[2] - bounds[0]) / resolution_degrees))
    height = int(round((bounds[3] - bounds[1]) / resolution_degrees))
    size = (height, width)

    classes = np.full(size, CLASS_UNKNOWN, dtype=np.uint8)

    # Start with the generic vegetated class so that unclassified land is
    # treated as vegetation rather than as unknown.
    classes[:] = CLASS_VEGETATED

    # Ocean.
    ocean_path = _natural_earth_path(natural_earth_dir, "ne_10m_ocean.shp")
    ocean = _rasterize(ocean_path, bounds, size, CLASS_OCEAN)
    classes[ocean > 0] = CLASS_OCEAN

    # Inland water.
    lakes_path = _natural_earth_path(natural_earth_dir, "ne_10m_lakes.shp")
    lakes = _rasterize(lakes_path, bounds, size, CLASS_INLAND_WATER)
    classes[lakes > 0] = CLASS_INLAND_WATER

    # Ice: glaciers and Antarctic ice shelves.
    glaciers_path = _natural_earth_path(natural_earth_dir, "ne_10m_glaciated_areas.shp")
    glaciers = _rasterize(glaciers_path, bounds, size, CLASS_ICE)
    classes[glaciers > 0] = CLASS_ICE

    shelves_path = _natural_earth_path(
        natural_earth_dir, "ne_10m_antarctic_ice_shelves_polys.shp")
    if os.path.exists(shelves_path):
        shelves = _rasterize(shelves_path, bounds, size, CLASS_ICE)
        classes[shelves > 0] = CLASS_ICE

    # Geography regions, most specific first so that a desert inside a
    # plateau is classified as a desert.
    regions_path = _natural_earth_path(
        natural_earth_dir, "ne_10m_geography_regions_polys.shp")
    regions = read_shapefile(regions_path)

    grouped: Dict[int, List] = {}
    for feature in regions:
        label = str(feature.attributes.get("FEATURECLA") or "").strip()
        class_id = REGION_CLASSES.get(label)
        if class_id is None:
            continue
        grouped.setdefault(class_id, []).append(feature)

    for class_id in sorted(grouped, reverse=True):
        mask = rasterize_features(grouped[class_id], bounds, size,
                                  value=float(class_id), dtype="uint8")
        classes[mask > 0] = class_id

    raster_path = os.path.join(output_directory, "landcover.tif")
    write_geotiff(
        raster_path,
        classes,
        bounds,
        crs="EPSG:4326",
        nodata=None,
        dtype="uint8",
    )

    counts: Dict[str, int] = {}
    values, frequencies = np.unique(classes, return_counts=True)
    for value, frequency in zip(values, frequencies):
        counts[CLASS_NAMES.get(int(value), str(int(value)))] = int(frequency)

    index = {
        "format": "earth-landcover-pack/1",
        "raster": "landcover.tif",
        "runtime_raster": "landcover.png",
        "crs": "EPSG:4326",
        "bounds": list(bounds),
        "resolution_degrees": resolution_degrees,
        "width": width,
        "height": height,
        "class_names": {str(k): v for k, v in CLASS_NAMES.items()},
        "class_counts": counts,
        "sources": [
            {
                "layer": "ne_10m_ocean",
                "classes": ["ocean"],
                "provider": "Natural Earth",
                "version": "5.1.1",
                "scale": "1:10m",
                "licence": "Public domain (Natural Earth terms of use)",
            },
            {
                "layer": "ne_10m_lakes",
                "classes": ["inland water"],
                "provider": "Natural Earth",
                "version": "5.1.1",
                "scale": "1:10m",
                "licence": "Public domain (Natural Earth terms of use)",
            },
            {
                "layer": "ne_10m_glaciated_areas",
                "classes": ["ice and glacier"],
                "provider": "Natural Earth",
                "version": "5.1.1",
                "scale": "1:10m",
                "licence": "Public domain (Natural Earth terms of use)",
            },
            {
                "layer": "ne_10m_antarctic_ice_shelves_polys",
                "classes": ["ice and glacier"],
                "provider": "Natural Earth",
                "version": "5.1.1",
                "scale": "1:10m",
                "licence": "Public domain (Natural Earth terms of use)",
            },
            {
                "layer": "ne_10m_geography_regions_polys",
                "classes": sorted(CLASS_NAMES.get(k, str(k))
                                  for k in REGION_CLASSES.values()),
                "provider": "Natural Earth",
                "version": "5.1.1",
                "scale": "1:10m",
                "licence": "Public domain (Natural Earth terms of use)",
            },
        ],
        "limitations": [
            "This is a 0.25 degree region classification, not a 10 m land-cover "
            "map. ESA WorldCover is the intended 10 m source and is recorded in "
            "data/manifest.json as not_ingested.",
            "Natural Earth provides no global forest-extent layer at 1:10m, so "
            "tree cover is derived from the region class, latitude, elevation "
            "and climatology rather than from a measured forest mask.",
        ],
    }

    # A PNG copy for the runtime: Unity loads it as a Texture2D and samples
    # the class value directly.  The class values are small integers, so an
    # 8-bit greyscale PNG stores them losslessly.
    png_path = os.path.join(output_directory, "landcover.png")
    try:
        from PIL import Image

        Image.fromarray(classes, mode="L").save(png_path, optimize=True)
    except ImportError:  # pragma: no cover - Pillow is a pipeline dependency
        png_path = ""

    index_path = os.path.join(output_directory, "landcover.json")
    with open(index_path, "w", encoding="utf-8") as handle:
        json.dump(index, handle, indent=2, sort_keys=True)

    return LandCoverPackResult(
        output_directory=output_directory,
        raster_path=raster_path,
        index_path=index_path,
        class_counts=counts,
        width=width,
        height=height,
        resolution_degrees=resolution_degrees,
    )


def read_landcover_pack(output_directory: str) -> Dict:
    """Read a built land-cover pack back into a dictionary.

    The reader exists so that the test suite and the release tooling can
    verify a pack without re-deriving it.  It reads the provenance file and
    the raster statistics; it never silently repairs anything.
    """
    index_path = os.path.join(output_directory, "landcover.json")
    if not os.path.isfile(index_path):
        raise FileNotFoundError(f"no land-cover index in {output_directory}")

    with open(index_path, "r", encoding="utf-8") as handle:
        index = json.load(handle)

    bounds = tuple(float(v) for v in index["bounds"])
    width = int(index["width"])
    height = int(index["height"])

    result: Dict = {
        "index": index,
        "provenance": index,
        "index_path": index_path,
        "raster_path": os.path.join(output_directory, index["raster"]),
        "png_path": os.path.join(output_directory, index.get("runtime_raster", "")),
        "width": width,
        "height": height,
        "bounds": bounds,
        "resolution_degrees": float(index["resolution_degrees"]),
        "class_counts": dict(index["class_counts"]),
        "class_names": {int(k): v for k, v in index["class_names"].items()},
    }

    # Recount the classes from the raster so that the provenance file cannot
    # drift away from the data it describes.
    tif_path = result["raster_path"]
    if os.path.isfile(tif_path):
        try:
            import rasterio

            with rasterio.open(tif_path) as source:
                values = source.read(1)

            observed: Dict[str, int] = {}
            uniques, frequencies = np.unique(values, return_counts=True)
            for value, frequency in zip(uniques, frequencies):
                name = CLASS_NAMES.get(int(value), str(int(value)))
                observed[name] = int(frequency)

            result["observed_class_counts"] = observed
        except ImportError:  # pragma: no cover - rasterio is a dependency
            pass

    return result
