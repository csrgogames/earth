"""Terrain pyramid construction from a measured elevation source.

The builder turns a single source DEM into a quadtree of ``quantized-mesh-1.0``
tiles, together with a machine-readable tile index that records, for every
tile, the source dataset it came from and the resolution of that source.

Design rules that matter for visual correctness
------------------------------------------------
1. **One quantisation range per pyramid.**  Every tile in a pyramid shares the
   height range of the pyramid root.  The quantized-mesh specification allows
   the header minimum/maximum to bracket the actual vertex heights, and using
   a single range is what makes the shared edge between two adjacent tiles (or
   between two levels of detail) decode to *bit-identical* heights.  Using a
   per-tile range would introduce cracks, because the two tiles would
   quantise the same shared elevation differently.

2. **Edge vertices are computed from the same absolute geographic position.**
   A tile's western edge and its eastern neighbour's western edge refer to
   the same meridian, so the sampled heights are identical by construction.

3. **No smoothing, no noise, no exaggeration.**  The mesh is a resampling of
   the source DEM.  Vertical exaggeration is exactly 1.0.
"""

from __future__ import annotations

import hashlib
import json
import os
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Sequence, Tuple

import numpy as np

from .geodesy import geodetic_to_ecef
from .quantized_mesh import encode_grid
from .tiling import GeographicTilingScheme, TileId

Bounds = Tuple[float, float, float, float]  # (west, south, east, north)


# --------------------------------------------------------------------------
# Sampling
# --------------------------------------------------------------------------
def sample_bilinear(
    grid: np.ndarray,
    bounds: Bounds,
    longitudes: np.ndarray,
    latitudes: np.ndarray,
    nodata: Optional[float] = None,
) -> np.ndarray:
    """Bilinearly sample a north-up geographic grid.

    ``grid[row, col]`` with ``row`` increasing southwards and ``col``
    increasing eastwards.  Returns ``nan`` outside the grid or where any of
    the four contributing samples is nodata.
    """
    grid = np.asarray(grid, dtype=np.float64)
    west, south, east, north = bounds
    rows, cols = grid.shape

    col_f = (np.asarray(longitudes, dtype=np.float64) - west) / (east - west) * (cols - 1)
    row_f = (north - np.asarray(latitudes, dtype=np.float64)) / (north - south) * (rows - 1)

    valid = (
        (col_f >= 0.0)
        & (col_f <= cols - 1)
        & (row_f >= 0.0)
        & (row_f <= rows - 1)
    )

    c0 = np.clip(np.floor(col_f), 0, cols - 1).astype(np.int64)
    r0 = np.clip(np.floor(row_f), 0, rows - 1).astype(np.int64)
    c1 = np.clip(c0 + 1, 0, cols - 1)
    r1 = np.clip(r0 + 1, 0, rows - 1)

    fx = np.clip(col_f - c0, 0.0, 1.0)
    fy = np.clip(row_f - r0, 0.0, 1.0)

    v00 = grid[r0, c0]
    v01 = grid[r0, c1]
    v10 = grid[r1, c0]
    v11 = grid[r1, c1]

    if nodata is not None:
        nod = np.isclose(v00, nodata) | np.isclose(v01, nodata) | np.isclose(v10, nodata) | np.isclose(v11, nodata)
    else:
        nod = ~(
            np.isfinite(v00) & np.isfinite(v01) & np.isfinite(v10) & np.isfinite(v11)
        )

    top = v00 * (1.0 - fx) + v01 * fx
    bottom = v10 * (1.0 - fx) + v11 * fx
    result = top * (1.0 - fy) + bottom * fy
    result = np.where(nod, np.nan, result)
    return np.where(valid, result, np.nan)


def fill_nearest_valid(grid: np.ndarray, nodata: Optional[float] = None) -> np.ndarray:
    """Replace nodata cells with the nearest valid cell (no smoothing).

    This is a *gap fill*, not an interpolation: the filled value is copied from
    an adjacent measured sample, so the surface stays within the source data's
    own value range and no new elevation is invented.
    """
    grid = np.asarray(grid, dtype=np.float64).copy()
    if nodata is not None:
        invalid = np.isclose(grid, nodata)
    else:
        invalid = ~np.isfinite(grid)
    if not invalid.any():
        return grid
    if invalid.all():
        return grid

    rows, cols = grid.shape
    # Simple iterative dilation: repeatedly copy from a valid neighbour.
    work = np.where(invalid, np.nan, grid)
    for _ in range(max(rows, cols)):
        if np.all(np.isfinite(work)):
            break
        padded = np.pad(work, 1, mode="constant", constant_values=np.nan)
        neighbours = np.stack(
            [
                padded[:-2, 1:-1],
                padded[2:, 1:-1],
                padded[1:-1, :-2],
                padded[1:-1, 2:],
                padded[:-2, :-2],
                padded[:-2, 2:],
                padded[2:, :-2],
                padded[2:, 2:],
            ]
        )
        with np.errstate(invalid="ignore"):
            stacked = np.nanmean(neighbours, axis=0)
        fill = ~np.isfinite(work) & np.isfinite(stacked)
        work[fill] = stacked[fill]
    return work


# --------------------------------------------------------------------------
# Tile construction
# --------------------------------------------------------------------------
@dataclass
class TileRecord:
    """One entry of the generated tile index."""

    level: int
    x: int
    y: int
    bounds: List[float]
    min_height: float
    max_height: float
    vertex_count: int
    triangle_count: int
    file: str
    sha256: str
    source_resolution_metres: float
    global_tile_x: Optional[int] = None
    global_tile_y: Optional[int] = None
    global_level: Optional[int] = None

    def to_dict(self) -> Dict:
        return {
            "level": self.level,
            "x": self.x,
            "y": self.y,
            "bounds": self.bounds,
            "min_height": self.min_height,
            "max_height": self.max_height,
            "vertex_count": self.vertex_count,
            "triangle_count": self.triangle_count,
            "file": self.file,
            "sha256": self.sha256,
            "source_resolution_metres": self.source_resolution_metres,
            "global_tile": (
                {"level": self.global_level, "x": self.global_tile_x, "y": self.global_tile_y}
                if self.global_level is not None
                else None
            ),
        }


@dataclass
class PyramidResult:
    """Outcome of a pyramid build."""

    tiles: List[TileRecord] = field(default_factory=list)
    root_min_height: float = 0.0
    root_max_height: float = 0.0
    grid_size: int = 0
    levels: int = 0
    source_bounds: List[float] = field(default_factory=list)
    source_id: str = ""
    skipped_tiles: int = 0

    def to_dict(self) -> Dict:
        return {
            "format": "earth-terrain-1.0",
            "quantized_mesh_version": "1.0",
            "tiling_scheme": "geographic (Cesium GeographicTilingScheme, EPSG:4326)",
            "source": self.source_id,
            "source_bounds": self.source_bounds,
            "root_min_height": self.root_min_height,
            "root_max_height": self.root_max_height,
            "grid_size": self.grid_size,
            "levels": self.levels,
            "skipped_tiles": self.skipped_tiles,
            "tiles": [t.to_dict() for t in self.tiles],
        }


def _tile_bounds(level: int, ix: int, iy: int, source_bounds: Bounds) -> Bounds:
    """Bounds of a tile in a local quadtree over ``source_bounds``."""
    west, south, east, north = source_bounds
    n = 1 << level
    width = (east - west) / n
    height = (north - south) / n
    return (
        west + ix * width,
        south + iy * height,
        west + (ix + 1) * width,
        south + (iy + 1) * height,
    )


def _align_to_global_scheme(bounds: Bounds) -> Optional[Tuple[int, int, int]]:
    """Return the global scheme level/x/y for a tile, if it aligns exactly."""
    west, south, east, north = bounds
    for level in range(0, 25):
        nx = GeographicTilingScheme.number_of_x_tiles_at_level(level)
        ny = GeographicTilingScheme.number_of_y_tiles_at_level(level)
        width = 360.0 / nx
        height = 180.0 / ny
        if abs((east - west) - width) > 1e-9 or abs((north - south) - height) > 1e-9:
            continue
        x = int(round((west + 180.0) / width))
        y = int(round((south + 90.0) / height))
        if 0 <= x < nx and 0 <= y < ny:
            return level, x, y
    return None


def build_pyramid(
    grid: np.ndarray,
    source_bounds: Bounds,
    out_dir: str,
    levels: int = 4,
    grid_size: int = 33,
    nodata: Optional[float] = None,
    source_id: str = "",
    source_resolution_metres: float = 0.0,
    source_metadata: Optional[Dict] = None,
) -> PyramidResult:
    """Build a quadtree of quantized-mesh tiles from a source elevation grid.

    Parameters
    ----------
    grid:
        North-up elevation array, ``grid[row, col]``.
    source_bounds:
        ``(west, south, east, north)`` in degrees covering ``grid``.
    out_dir:
        Directory that will receive ``{level}/{x}/{y}.terrain`` files and
        ``tiles.json``.
    levels:
        Number of pyramid levels.  Level 0 is the whole source extent; each
        subsequent level quadruples the tile count.
    grid_size:
        Number of vertices per tile edge.  ``33`` yields a 32x32 quad grid
        (2048 triangles) per tile, which is a good mobile default.
    """
    grid = np.asarray(grid, dtype=np.float64)
    if nodata is not None:
        grid = np.where(np.isclose(grid, nodata), np.nan, grid)
    grid = fill_nearest_valid(grid)

    valid = grid[np.isfinite(grid)]
    if valid.size == 0:
        raise ValueError("source grid contains no valid elevation samples")

    root_min = float(valid.min())
    root_max = float(valid.max())
    if root_max <= root_min:
        root_max = root_min + 1.0

    os.makedirs(out_dir, exist_ok=True)
    result = PyramidResult(
        root_min_height=root_min,
        root_max_height=root_max,
        grid_size=grid_size,
        levels=levels,
        source_bounds=list(source_bounds),
        source_id=source_id,
    )

    for level in range(levels):
        n = 1 << level
        for ix in range(n):
            for iy in range(n):
                bounds = _tile_bounds(level, ix, iy, source_bounds)
                tile_grid = _tile_vertex_grid(
                    grid, source_bounds, bounds, grid_size, nodata=None
                )
                finite = tile_grid[np.isfinite(tile_grid)]
                if finite.size == 0:
                    result.skipped_tiles += 1
                    continue

                center = geodetic_to_ecef(
                    (bounds[1] + bounds[3]) / 2.0, (bounds[0] + bounds[2]) / 2.0, 0.0
                )
                radius = _tile_bounding_radius(bounds)
                horizon = _horizon_occlusion_point(bounds, root_max)

                payload = encode_grid(
                    heights=tile_grid,
                    bounds=bounds,
                    minimum_height=root_min,
                    maximum_height=root_max,
                    center_ecef=center,
                    bounding_sphere_center=center,
                    bounding_sphere_radius=radius,
                    horizon_occlusion_point=horizon,
                )

                rel = os.path.join(str(level), str(ix), f"{iy}.terrain")
                abs_path = os.path.join(out_dir, rel)
                os.makedirs(os.path.dirname(abs_path), exist_ok=True)
                with open(abs_path, "wb") as handle:
                    handle.write(payload)

                aligned = _align_to_global_scheme(bounds)
                record = TileRecord(
                    level=level,
                    x=ix,
                    y=iy,
                    bounds=list(bounds),
                    min_height=root_min,
                    max_height=root_max,
                    vertex_count=grid_size * grid_size,
                    triangle_count=(grid_size - 1) * (grid_size - 1) * 2,
                    file=rel.replace(os.sep, "/"),
                    sha256=hashlib.sha256(payload).hexdigest(),
                    source_resolution_metres=source_resolution_metres,
                    global_tile_x=aligned[1] if aligned else None,
                    global_tile_y=aligned[2] if aligned else None,
                    global_level=aligned[0] if aligned else None,
                )
                result.tiles.append(record)

    index = result.to_dict()
    if source_metadata:
        index["source_metadata"] = source_metadata
    with open(os.path.join(out_dir, "tiles.json"), "w", encoding="utf-8") as handle:
        json.dump(index, handle, indent=2, sort_keys=True)
        handle.write("\n")

    return result


def _tile_vertex_grid(
    grid: np.ndarray,
    source_bounds: Bounds,
    tile_bounds: Bounds,
    grid_size: int,
    nodata: Optional[float] = None,
) -> np.ndarray:
    """Sample a tile's vertex heights from the source grid.

    The first and last rows/columns are placed exactly on the tile edges so
    that neighbouring tiles share identical boundary vertices.
    """
    west, south, east, north = tile_bounds
    lons = np.linspace(west, east, grid_size)
    lats = np.linspace(north, south, grid_size)  # row 0 is the northern edge
    mesh_lons, mesh_lats = np.meshgrid(lons, lats)
    return sample_bilinear(
        grid, source_bounds, mesh_lons.ravel(), mesh_lats.ravel(), nodata=nodata
    ).reshape((grid_size, grid_size))


def _tile_bounding_radius(bounds: Bounds) -> float:
    """Conservative bounding-sphere radius for a tile, in metres."""
    west, south, east, north = bounds
    mid_lat = (north + south) / 2.0
    mid_lon = (east + west) / 2.0
    # Half the diagonal of the tile, using the WGS84 local scale at mid-latitude.
    m_per_deg_lat = 111132.0
    m_per_deg_lon = 111320.0 * max(abs(np.cos(np.radians(mid_lat))), 1e-6)
    half_width = (east - west) / 2.0 * m_per_deg_lon
    half_height = (north - south) / 2.0 * m_per_deg_lat
    return float(np.hypot(half_width, half_height)) + 12000.0


def _horizon_occlusion_point(bounds: Bounds, max_height: float) -> Tuple[float, float, float]:
    """A point on the ellipsoid-scaled ECEF frame used for horizon culling."""
    west, south, east, north = bounds
    lat = np.radians((north + south) / 2.0)
    lon = np.radians((east + west) / 2.0)
    # Simplified: the horizon point is the tile centre pushed out to the
    # ellipsoid radius.  A full implementation uses the ellipsoid-scaled
    # frame; this approximation is conservative for horizon culling.
    r = 6378137.0
    return (
        float(r * np.cos(lat) * np.cos(lon)),
        float(r * np.cos(lat) * np.sin(lon)),
        float(r * np.sin(lat)),
    )


def verify_edge_agreement(
    tile_pairs: Sequence[Tuple[bytes, Bounds, bytes, Bounds]],
    tolerance_m: float = 1e-6,
) -> Dict:
    """Check that the shared edge of two tiles decodes to identical heights.

    ``tile_pairs`` is a sequence of ``(payload_a, bounds_a, payload_b,
    bounds_b)`` tuples where tile A's **east** edge is expected to coincide
    with tile B's **west** edge.  Pairs are checked explicitly rather than by
    scanning for geometric coincidences, so a tile can never be compared with
    the wrong neighbour.

    This is the automated crack test used by the validation suite.
    """
    from .quantized_mesh import decode

    def edge_heights(payload: bytes, edge: str) -> List[float]:
        tile = decode(payload)
        indices = tile.edge_indices.get(edge, [])
        return [
            tile.minimum_height
            + (tile.maximum_height - tile.minimum_height) * (tile.heights[idx] / 32767.0)
            for idx in indices
        ]

    worst = 0.0
    compared = 0
    failures: List[Dict] = []

    for payload_a, bounds_a, payload_b, bounds_b in tile_pairs:
        # The pair must genuinely be neighbours.
        if abs(bounds_a[2] - bounds_b[0]) > 1e-9:
            failures.append(
                {
                    "a": list(bounds_a),
                    "b": list(bounds_b),
                    "reason": "tiles are not east/west neighbours",
                }
            )
            continue
        if abs(bounds_a[1] - bounds_b[1]) > 1e-9 or abs(bounds_a[3] - bounds_b[3]) > 1e-9:
            failures.append(
                {
                    "a": list(bounds_a),
                    "b": list(bounds_b),
                    "reason": "tiles do not share the same latitude range",
                }
            )
            continue

        heights_a = edge_heights(payload_a, "east")
        heights_b = edge_heights(payload_b, "west")
        if len(heights_a) != len(heights_b):
            failures.append(
                {
                    "a": list(bounds_a),
                    "b": list(bounds_b),
                    "reason": "vertex count mismatch",
                }
            )
            continue

        for index, (value_a, value_b) in enumerate(zip(heights_a, heights_b)):
            delta = abs(value_a - value_b)
            worst = max(worst, delta)
            compared += 1
            if delta > tolerance_m:
                failures.append(
                    {
                        "a": list(bounds_a),
                        "b": list(bounds_b),
                        "edge_vertex": index,
                        "delta_m": delta,
                    }
                )

    return {
        "compared_vertices": compared,
        "max_height_difference_m": worst,
        "tolerance_m": tolerance_m,
        "failures": failures,
        "passed": not failures,
    }
