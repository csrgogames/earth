"""Construction of the global reference base layer.

The global base is the always-available, globally complete layer that the
globe view uses before (or instead of) any high-resolution DEM pack.  It is
built from **real, open, globally complete** sources:

* **Land mask** - rasterised from the Natural Earth 1:10m land polygons, so
  coastlines and islands are the real ones.
* **Bathymetry** - rasterised from the Natural Earth 1:10m bathymetry
  polygons, which carry an explicit ``depth`` attribute per zone.  The
  resulting global seafloor is a **zonal** model: every ocean cell is assigned
  the depth of the published zone that contains it.  This is honest about the
  source resolution - it is a depth-class product, not a continuous measured
  bathymetric surface - and the runtime labels it as such.
* **Hydrology** - rivers and lakes from the Natural Earth 1:10m datasets.
* **Relief imagery** - the Natural Earth global shaded-relief raster
  (including ocean bathymetry shading), used purely as an appearance layer.

Where a measured DEM is available (Copernicus DEM GLO-30, ETOPO 2022, SRTM),
:func:`build_global_base` will use it to raise the land surface to real
elevations; the caller decides which source to use and the choice is recorded
in the output manifest.
"""

from __future__ import annotations

import json
import os
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Tuple

import numpy as np

from .demio import elevation_stats, write_geotiff
from .vectors import feature_count, read_shapefile, rasterize_features

# Natural Earth bathymetry files, ordered from shallow to deep.  Each file
# covers the depth band whose upper bound is the number in the file name.
BATHYMETRY_FILES = [
    ("ne_10m_bathymetry_L_0.shp", 0),
    ("ne_10m_bathymetry_K_200.shp", 200),
    ("ne_10m_bathymetry_J_1000.shp", 1000),
    ("ne_10m_bathymetry_I_2000.shp", 2000),
    ("ne_10m_bathymetry_H_3000.shp", 3000),
    ("ne_10m_bathymetry_G_4000.shp", 4000),
    ("ne_10m_bathymetry_F_5000.shp", 5000),
    ("ne_10m_bathymetry_E_6000.shp", 6000),
    ("ne_10m_bathymetry_D_7000.shp", 7000),
    ("ne_10m_bathymetry_C_8000.shp", 8000),
    ("ne_10m_bathymetry_B_9000.shp", 9000),
    ("ne_10m_bathymetry_A_10000.shp", 10000),
]

GLOBAL_BOUNDS = (-180.0, -90.0, 180.0, 90.0)


@dataclass
class BaseBuildResult:
    """Summary of a global base build."""

    resolution_degrees: float
    shape: Tuple[int, int]
    land_cells: int = 0
    ocean_cells: int = 0
    bathymetry_zones: Dict[str, int] = field(default_factory=dict)
    outputs: Dict[str, str] = field(default_factory=dict)
    notes: List[str] = field(default_factory=list)

    def to_dict(self) -> Dict:
        return {
            "format": "earth-base-1.0",
            "resolution_degrees": self.resolution_degrees,
            "shape": list(self.shape),
            "land_cells": self.land_cells,
            "ocean_cells": self.ocean_cells,
            "bathymetry_zones": self.bathymetry_zones,
            "outputs": self.outputs,
            "notes": self.notes,
        }


def _natural_earth_path(ne_dir: str, filename: str) -> str:
    """Locate a Natural Earth file in either the flat or the sub-directory layout."""
    direct = os.path.join(ne_dir, filename)
    if os.path.exists(direct):
        return direct
    for root, _dirs, files in os.walk(ne_dir):
        if filename in files:
            return os.path.join(root, filename)
    raise FileNotFoundError(f"{filename} not found under {ne_dir}")


def build_land_mask(
    ne_dir: str, resolution_degrees: float = 0.25
) -> Tuple[np.ndarray, Tuple[float, float, float, float]]:
    """Rasterise the Natural Earth land polygons into a global land mask."""
    path = _natural_earth_path(ne_dir, "ne_10m_land.shp")
    features = read_shapefile(path)

    width = int(round(360.0 / resolution_degrees))
    height = int(round(180.0 / resolution_degrees))
    mask = rasterize_features(
        features,
        GLOBAL_BOUNDS,
        (height, width),
        value=1.0,
        all_touched=True,
        dtype="float32",
    )
    return mask, GLOBAL_BOUNDS


def build_bathymetry(
    ne_dir: str, resolution_degrees: float = 0.25
) -> Tuple[np.ndarray, Dict[str, int], Tuple[float, float, float, float]]:
    """Rasterise the Natural Earth bathymetry depth zones into a global grid.

    Returns the depth grid (metres, negative below sea level) and a count of
    the cells assigned to each published depth zone.
    """
    width = int(round(360.0 / resolution_degrees))
    height = int(round(180.0 / resolution_degrees))
    depth = np.full((height, width), np.nan, dtype=np.float64)
    counts: Dict[str, int] = {}

    for filename, zone_depth in BATHYMETRY_FILES:
        try:
            path = _natural_earth_path(ne_dir, filename)
        except FileNotFoundError:
            continue
        features = read_shapefile(path)
        if not features:
            continue

        burned = rasterize_features(
            features,
            GLOBAL_BOUNDS,
            (height, width),
            value=float(zone_depth),
            all_touched=True,
            dtype="float32",
        )
        # Deeper zones are written first, so shallower zones overwrite them
        # where they overlap (which is how the source polygons are nested).
        mask = burned > 0
        depth[mask] = float(zone_depth)
        counts[str(zone_depth)] = int(mask.sum())

    return depth, counts, GLOBAL_BOUNDS


def build_global_base(
    ne_dir: str,
    out_dir: str,
    resolution_degrees: float = 0.25,
    land_elevation_grid: Optional[np.ndarray] = None,
    land_elevation_bounds: Optional[Tuple[float, float, float, float]] = None,
) -> BaseBuildResult:
    """Build the global reference base layer.

    Parameters
    ----------
    ne_dir:
        Directory containing the Natural Earth shapefiles.
    out_dir:
        Output directory for the generated rasters and metadata.
    resolution_degrees:
        Cell size of the global grid.
    land_elevation_grid:
        Optional measured land elevation (e.g. a DEM) used to raise the land
        surface.  When omitted the land surface is left at the base level and
        the result records that fact.
    """
    os.makedirs(out_dir, exist_ok=True)
    notes: List[str] = []

    land_mask, bounds = build_land_mask(ne_dir, resolution_degrees)
    depth, zone_counts, _ = build_bathymetry(ne_dir, resolution_degrees)

    height, width = land_mask.shape
    surface = np.full((height, width), np.nan, dtype=np.float64)

    # Ocean floor: the published depth of the zone containing each cell.
    ocean = depth > 0
    surface[ocean] = -depth[ocean]

    # Land: measured elevation when a DEM was supplied, otherwise the base
    # level.  This is recorded explicitly in the metadata so the runtime can
    # label the coverage honestly.
    land = land_mask > 0.5
    if land_elevation_grid is not None and land_elevation_bounds is not None:
        land_surface, _ = _resample_land(
            land_elevation_grid, land_elevation_bounds, bounds, (height, width)
        )
        surface[land] = land_surface[land]
        notes.append(
            "Land elevations come from the supplied measured DEM; see "
            "data/manifest.json for its provenance."
        )
    else:
        surface[land] = 0.0
        notes.append(
            "No measured land DEM was supplied for this build; land cells sit "
            "at the base level (0 m). The runtime labels this coverage as "
            "coarse/unmeasured until a DEM pack is installed."
        )

    # Any cell that is neither land nor inside a mapped bathymetry zone
    # (typically open ocean outside the mapped zones) is treated as deep
    # ocean at the deepest published zone.
    unmapped = ~np.isfinite(surface)
    if unmapped.any():
        surface[unmapped] = -10000.0
        notes.append(
            "Ocean cells outside every published bathymetry polygon were "
            "assigned the deepest published zone (-10000 m)."
        )

    land_path = os.path.join(out_dir, "land_mask.tif")
    depth_path = os.path.join(out_dir, "bathymetry_depth.tif")
    surface_path = os.path.join(out_dir, "base_surface.tif")

    write_geotiff(land_path, land_mask, bounds, nodata=-1.0)
    write_geotiff(depth_path, np.nan_to_num(depth, nan=-10000.0), bounds, nodata=-32768.0)
    write_geotiff(surface_path, surface, bounds, nodata=-32768.0)

    stats = elevation_stats(surface)
    result = BaseBuildResult(
        resolution_degrees=resolution_degrees,
        shape=(height, width),
        land_cells=int(land.sum()),
        ocean_cells=int((~land).sum()),
        bathymetry_zones=zone_counts,
        outputs={
            "land_mask": os.path.basename(land_path),
            "bathymetry_depth": os.path.basename(depth_path),
            "base_surface": os.path.basename(surface_path),
        },
        notes=notes,
    )

    metadata = result.to_dict()
    metadata["statistics"] = stats.to_dict()
    metadata["sources"] = {
        "land": "Natural Earth 1:10m land polygons",
        "bathymetry": "Natural Earth 1:10m bathymetry polygons (depth attribute)",
    }
    with open(os.path.join(out_dir, "base.json"), "w", encoding="utf-8") as handle:
        json.dump(metadata, handle, indent=2, sort_keys=True)
        handle.write("\n")

    return result


def _resample_land(
    grid: np.ndarray,
    src_bounds: Tuple[float, float, float, float],
    dst_bounds: Tuple[float, float, float, float],
    dst_size: Tuple[int, int],
) -> Tuple[np.ndarray, Tuple[float, float, float, float]]:
    """Resample a land elevation grid onto the global base grid."""
    from .demio import resample_to_grid

    data = resample_to_grid(
        grid,
        src_bounds,
        "EPSG:4326",
        dst_bounds,
        dst_size,
        nodata=None,
        method="bilinear",
    )
    # resample_to_grid expects (rows, cols).
    return data, dst_bounds
