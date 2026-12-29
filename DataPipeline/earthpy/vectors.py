"""Vector dataset access and rasterisation for the EARTH pipeline.

The project consumes **Natural Earth** vector data (public domain) for the
global coastline, land polygons, lakes, rivers and bathymetric depth zones.
These are the coarse, globally complete layers; regional high-resolution
products are added by the DEM pipeline when their licences allow
redistribution.

Nothing in this module invents geography: polygons are read verbatim from the
source shapefiles and rasterised with GDAL's polygon rasteriser.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from typing import Dict, Iterable, Iterator, List, Optional, Sequence, Tuple

import numpy as np


@dataclass
class VectorFeature:
    """A single vector feature with its attributes."""

    geometry: Dict
    attributes: Dict[str, object]

    @property
    def bounds(self) -> Optional[Tuple[float, float, float, float]]:
        geo = self.geometry
        if geo.get("type") == "Polygon":
            xs = [p[0] for p in geo["coordinates"][0]]
            ys = [p[1] for p in geo["coordinates"][0]]
            return min(xs), min(ys), max(xs), max(ys)
        if geo.get("type") == "LineString":
            xs = [p[0] for p in geo["coordinates"]]
            ys = [p[1] for p in geo["coordinates"]]
            return min(xs), min(ys), max(xs), max(ys)
        return None


def read_shapefile(path: str, limit: Optional[int] = None) -> List[VectorFeature]:
    """Read a shapefile into a list of GeoJSON-style features."""
    import shapefile

    if not os.path.exists(path):
        raise FileNotFoundError(path)

    reader = shapefile.Reader(path)
    field_names = [f[0] for f in reader.fields[1:]]
    features: List[VectorFeature] = []
    for index, shape_record in enumerate(reader.iterShapeRecords()):
        if limit is not None and index >= limit:
            break
        attributes = {
            name: shape_record.record[i] for i, name in enumerate(field_names)
        }
        features.append(
            VectorFeature(
                geometry=shape_record.shape.__geo_interface__,
                attributes=attributes,
            )
        )
    reader.close()
    return features


def shapefile_bounds(path: str) -> Tuple[float, float, float, float]:
    """Return the bounding box of a shapefile as ``(west, south, east, north)``."""
    import shapefile

    reader = shapefile.Reader(path)
    bbox = reader.bbox
    reader.close()
    return bbox[0], bbox[1], bbox[2], bbox[3]


def rasterize_features(
    features: Sequence[VectorFeature],
    bounds: Tuple[float, float, float, float],
    size: Tuple[int, int],
    value: float = 1.0,
    all_touched: bool = True,
    dtype: str = "float32",
) -> np.ndarray:
    """Rasterise polygon features onto a regular lat/lon grid.

    ``size`` is ``(rows, cols)`` - the same convention as the rest of the
    pipeline (row 0 is the northern edge).

    ``all_touched`` defaults to True so that thin coastal features (small
    islands, narrow spits) are not dropped by a conservative centre-based
    rasterisation rule.
    """
    from rasterio.features import rasterize
    from rasterio.transform import from_bounds

    west, south, east, north = bounds
    rows, cols = size
    transform = from_bounds(west, south, east, north, cols, rows)

    if not features:
        return np.zeros((rows, cols), dtype=dtype)

    shapes = [(f.geometry, value) for f in features]
    burned = rasterize(
        shapes,
        out_shape=size,
        transform=transform,
        fill=0.0,
        all_touched=all_touched,
        dtype=dtype,
    )
    return burned


def feature_count(path: str) -> int:
    """Number of records in a shapefile."""
    import shapefile

    reader = shapefile.Reader(path)
    count = len(reader)
    reader.close()
    return count


def line_length_degrees(path: str) -> float:
    """Total length of the polyline features in a shapefile, in degrees."""
    total = 0.0
    for feature in read_shapefile(path):
        if feature.geometry.get("type") != "LineString":
            continue
        coords = feature.geometry["coordinates"]
        for i in range(len(coords) - 1):
            dx = coords[i + 1][0] - coords[i][0]
            dy = coords[i + 1][1] - coords[i][1]
            total += (dx * dx + dy * dy) ** 0.5
    return total


def filter_features(
    features: Iterable[VectorFeature], **conditions
) -> Iterator[VectorFeature]:
    """Yield features whose attributes match every supplied condition."""
    for feature in features:
        if all(feature.attributes.get(key) == value for key, value in conditions.items()):
            yield feature
