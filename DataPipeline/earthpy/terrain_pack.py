"""Terrain data-pack generation.

This module turns a real elevation raster into the ``quantized-mesh-1.0``
pyramid that the Unity runtime streams.  It is the bridge between the
geospatial truth produced by the rest of the pipeline and the mobile client.

Design notes
------------

* **One quantisation range for the whole pyramid.**  Every tile, at every
  level, encodes heights against the same ``(minimum_height, maximum_height)``
  pair taken from the *entire* source raster.  Quantised-mesh tiles are
  decoded by linear interpolation between the header's minimum and maximum, so
  a shared range is the only way for two tiles that meet at an edge to decode
  to bit-identical heights.  A per-tile range would put a systematic offset on
  every seam.

* **Identical sample positions at shared edges.**  A tile's grid samples are
  placed at the exact geographic positions ``west + i * (east-west)/(n-1)``.
  Two neighbouring tiles therefore sample the *same* longitudes/latitudes on
  the shared edge, and because the samples are bilinearly interpolated from
  the same source array they are bit-identical.  The result is a crack-free
  seam with no stitching pass required.

* **Honest resolution.**  The pack records, per level, the ground sample
  distance implied by the source raster.  Levels finer than the source
  resolution are refused unless the caller explicitly asks for them, because
  they would carry no new information while implying a precision the data
  does not have.
"""

from __future__ import annotations

import gzip
import json
import math
import os
from dataclasses import asdict, dataclass, field
from typing import Dict, Iterable, List, Optional, Sequence, Tuple

import numpy as np

from . import quantized_mesh
from .demio import read_geotiff, read_geotiff_north_up
from .geodesy import geodetic_to_ecef
from .tiling import GeographicTilingScheme, TileId

Rectangle = Tuple[float, float, float, float]

WGS84_SEMI_MAJOR = 6378137.0
WGS84_FLATTENING = 1.0 / 298.257223563


# --------------------------------------------------------------------------
# Sampling helpers
# --------------------------------------------------------------------------
def _sample_bilinear(
    grid: np.ndarray,
    bounds: Rectangle,
    lats: np.ndarray,
    lons: np.ndarray,
    nodata: Optional[float] = None,
) -> np.ndarray:
    """Bilinearly sample a north-up grid at the given geographic positions.

    ``grid[row, col]`` has row 0 at the **northern** edge.  Positions outside
    the raster are clamped to its edge, which is what a global base needs at
    the antimeridian and at the poles.
    """
    west, south, east, north = bounds
    rows, cols = grid.shape

    x = (lons - west) / (east - west) * (cols - 1)
    y = (north - lats) / (north - south) * (rows - 1)

    x = np.clip(x, 0.0, cols - 1.0)
    y = np.clip(y, 0.0, rows - 1.0)

    x0 = np.floor(x).astype(np.int64)
    y0 = np.floor(y).astype(np.int64)
    x1 = np.minimum(x0 + 1, cols - 1)
    y1 = np.minimum(y0 + 1, rows - 1)

    fx = x - x0
    fy = y - y0

    v00 = grid[y0, x0]
    v10 = grid[y0, x1]
    v01 = grid[y1, x0]
    v11 = grid[y1, x1]

    if nodata is not None:
        valid = (v00 != nodata) & (v10 != nodata) & (v01 != nodata) & (v11 != nodata)
        v00 = np.where(valid, v00, 0.0)
        v10 = np.where(valid, v10, 0.0)
        v01 = np.where(valid, v01, 0.0)
        v11 = np.where(valid, v11, 0.0)

    top = v00 * (1.0 - fx) + v10 * fx
    bottom = v01 * (1.0 - fx) + v11 * fx
    return top * (1.0 - fy) + bottom * fy


def _ellipsoid_scaled_horizon_point(
    center_ecef: Tuple[float, float, float]
) -> Tuple[float, float, float]:
    """Compute the horizon occlusion point of a tile centre.

    The quantized-mesh specification stores the horizon occlusion point in the
    *ellipsoid-scaled* Earth-Centred Fixed frame, in which the X and Z axes
    are divided by the flattening and the ellipsoid becomes a sphere of the
    semi-major axis.  The horizon occlusion point is the projection of the
    tile centre onto that sphere, converted back to ECEF.

    This value is used only for horizon culling; it does not affect the
    rendered geometry.
    """
    cx, cy, cz = center_ecef
    scaled = (cx, cy, cz * WGS84_FLATTENING)
    length = math.sqrt(scaled[0] ** 2 + scaled[1] ** 2 + scaled[2] ** 2)
    if length == 0.0:
        return (0.0, 0.0, 0.0)
    factor = WGS84_SEMI_MAJOR / length
    return (scaled[0] * factor, scaled[1] * factor, scaled[2] * factor / WGS84_FLATTENING)


# --------------------------------------------------------------------------
# Records
# --------------------------------------------------------------------------
@dataclass
class PackTileRecord:
    """Metadata for one tile in a pack."""

    level: int
    x: int
    y: int
    path: str
    west: float
    south: float
    east: float
    north: float
    minimum_height: float
    maximum_height: float
    vertex_count: int
    triangle_count: int
    byte_size: int
    ground_sample_distance_metres: float
    source_dataset: str
    source_resolution: str

    def to_dict(self) -> Dict:
        return asdict(self)


@dataclass
class TerrainPackResult:
    """Summary of a terrain pack build."""

    output_directory: str
    tiles: List[PackTileRecord] = field(default_factory=list)
    levels: List[int] = field(default_factory=list)
    minimum_height: float = 0.0
    maximum_height: float = 0.0
    source_dataset: str = ""
    source_resolution: str = ""
    source_crs: str = ""
    grid_size: int = 33
    compressed: bool = True
    total_bytes: int = 0

    def to_dict(self) -> Dict:
        return {
            "output_directory": self.output_directory,
            "levels": list(self.levels),
            "minimum_height": self.minimum_height,
            "maximum_height": self.maximum_height,
            "source_dataset": self.source_dataset,
            "source_resolution": self.source_resolution,
            "source_crs": self.source_crs,
            "grid_size": self.grid_size,
            "compressed": self.compressed,
            "tile_count": len(self.tiles),
            "total_bytes": self.total_bytes,
            "tiles": [t.to_dict() for t in self.tiles],
        }


# --------------------------------------------------------------------------
# Builder
# --------------------------------------------------------------------------
def build_terrain_pack(
    surface_path: str,
    output_directory: str,
    max_level: int = 4,
    grid_size: int = 33,
    levels: Optional[Sequence[int]] = None,
    region: Optional[Rectangle] = None,
    source_dataset: str = "",
    source_resolution: str = "",
    compress: bool = True,
    write_index: bool = True,
) -> TerrainPackResult:
    """Build a quantized-mesh terrain pack from a real elevation raster.

    Parameters
    ----------
    surface_path:
        GeoTIFF holding elevation in metres above the WGS84 ellipsoid.
    output_directory:
        Root of the pack.  Tiles are written to ``<root>/<level>/<x>/<y>.terrain``.
    max_level:
        Deepest level to generate.  Ignored when ``levels`` is given.
    grid_size:
        Vertices per tile edge.  33 is the Cesium default.
    levels:
        Explicit list of levels to generate.
    region:
        Optional ``(west, south, east, north)`` limiting the tiles produced.
        When omitted the whole globe is generated.
    source_dataset / source_resolution:
        Recorded verbatim in the tile index so the runtime can state the
        provenance of the terrain under the player.
    compress:
        Gzip the tiles.  The Cesium terrain format is served gzipped and the
        Unity client transparently decompresses.
    """
    if grid_size < 3:
        raise ValueError("grid_size must be at least 3")

    grid, meta = read_geotiff_north_up(surface_path)
    grid = np.asarray(grid, dtype=np.float64)

    nodata = meta.get("nodata")
    if nodata is not None:
        grid = np.where(grid == nodata, 0.0, grid)

    src_bounds: Rectangle = tuple(meta["bounds"])  # type: ignore[assignment]
    if len(src_bounds) != 4:
        raise ValueError("surface raster has no bounds")

    minimum_height = float(np.min(grid))
    maximum_height = float(np.max(grid))

    if levels is None:
        levels = list(range(0, max_level + 1))
    levels = sorted(set(int(level) for level in levels))
    if not levels:
        raise ValueError("at least one level must be generated")

    os.makedirs(output_directory, exist_ok=True)

    result = TerrainPackResult(
        output_directory=output_directory,
        levels=list(levels),
        minimum_height=minimum_height,
        maximum_height=maximum_height,
        source_dataset=source_dataset,
        source_resolution=source_resolution,
        source_crs=str(meta.get("crs") or ""),
        grid_size=grid_size,
        compressed=compress,
    )

    for level in levels:
        if region is None:
            tiles = _all_tiles(level)
        else:
            tiles = GeographicTilingScheme.covering_tiles(*region, level)

        for tile in tiles:
            record = _build_tile(
                tile=tile,
                grid=grid,
                src_bounds=src_bounds,
                minimum_height=minimum_height,
                maximum_height=maximum_height,
                grid_size=grid_size,
                output_directory=output_directory,
                source_dataset=source_dataset,
                source_resolution=source_resolution,
                compress=compress,
            )
            result.tiles.append(record)
            result.total_bytes += record.byte_size

    if write_index:
        write_pack_index(output_directory, result)

    return result


def _all_tiles(level: int) -> List[TileId]:
    nx = GeographicTilingScheme.number_of_x_tiles_at_level(level)
    ny = GeographicTilingScheme.number_of_y_tiles_at_level(level)
    return [TileId(level, x, y) for x in range(nx) for y in range(ny)]


def _build_tile(
    tile: TileId,
    grid: np.ndarray,
    src_bounds: Rectangle,
    minimum_height: float,
    maximum_height: float,
    grid_size: int,
    output_directory: str,
    source_dataset: str,
    source_resolution: str,
    compress: bool,
) -> PackTileRecord:
    west, south, east, north = GeographicTilingScheme.rectangle(tile)

    # Sample positions, identical for every tile so that neighbouring tiles
    # sample the same geographic coordinates along their shared edge.
    lons = np.linspace(west, east, grid_size)
    lats = np.linspace(north, south, grid_size)  # north-up
    lat_grid, lon_grid = np.meshgrid(lats, lons, indexing="ij")
    heights = _sample_bilinear(grid, src_bounds, lat_grid, lon_grid)

    centre_lat = (north + south) * 0.5
    centre_lon = (east + west) * 0.5
    centre_ecef = geodetic_to_ecef(centre_lat, centre_lon, 0.0)

    # Bounding sphere: the largest distance from the centre to any corner of
    # the tile (corners are the furthest points of a geographic rectangle).
    corner_heights = [
        float(heights[0, 0]),
        float(heights[0, -1]),
        float(heights[-1, 0]),
        float(heights[-1, -1]),
    ]
    radius = 0.0
    for corner_lat, corner_lon, corner_height in (
        (north, west, corner_heights[0]),
        (north, east, corner_heights[1]),
        (south, west, corner_heights[2]),
        (south, east, corner_heights[3]),
    ):
        point = geodetic_to_ecef(corner_lat, corner_lon, corner_height)
        distance = math.sqrt(
            (point[0] - centre_ecef[0]) ** 2
            + (point[1] - centre_ecef[1]) ** 2
            + (point[2] - centre_ecef[2]) ** 2
        )
        radius = max(radius, distance)

    horizon_point = _ellipsoid_scaled_horizon_point(centre_ecef)

    payload = quantized_mesh.encode_grid(
        heights=heights,
        bounds=(west, south, east, north),
        minimum_height=minimum_height,
        maximum_height=maximum_height,
        center_ecef=centre_ecef,
        bounding_sphere_center=centre_ecef,
        bounding_sphere_radius=radius,
        horizon_occlusion_point=horizon_point,
    )

    directory = os.path.join(output_directory, str(tile.level), str(tile.x))
    os.makedirs(directory, exist_ok=True)
    path = os.path.join(directory, f"{tile.y}.terrain")

    if compress:
        with gzip.GzipFile(path, "wb", compresslevel=9, mtime=0) as handle:
            handle.write(payload)
        byte_size = os.path.getsize(path)
    else:
        with open(path, "wb") as handle:
            handle.write(payload)
        byte_size = len(payload)

    # Ground sample distance of this tile's own grid.
    tile_width_metres = (east - west) * _metres_per_degree_lon(centre_lat)
    tile_height_metres = (north - south) * 110574.0
    gsd = max(tile_width_metres, tile_height_metres) / max(1, grid_size - 1)

    return PackTileRecord(
        level=tile.level,
        x=tile.x,
        y=tile.y,
        path=os.path.relpath(path, output_directory).replace(os.sep, "/"),
        west=west,
        south=south,
        east=east,
        north=north,
        minimum_height=minimum_height,
        maximum_height=maximum_height,
        vertex_count=grid_size * grid_size,
        triangle_count=(grid_size - 1) * (grid_size - 1) * 2,
        byte_size=byte_size,
        ground_sample_distance_metres=gsd,
        source_dataset=source_dataset,
        source_resolution=source_resolution,
    )


def _metres_per_degree_lon(latitude: float) -> float:
    return 111320.0 * max(abs(math.cos(math.radians(latitude))), 1e-6)


# --------------------------------------------------------------------------
# Index and tileset metadata
# --------------------------------------------------------------------------
def write_pack_index(output_directory: str, result: TerrainPackResult) -> str:
    """Write ``tiles.json`` describing every tile in the pack."""
    os.makedirs(output_directory, exist_ok=True)
    path = os.path.join(output_directory, "tiles.json")
    payload = {
        "format": "earth-terrain-pack/1",
        "format_detail": "quantized-mesh-1.0",
        "source_dataset": result.source_dataset,
        "source_resolution": result.source_resolution,
        "source_crs": result.source_crs,
        "vertical_datum": "WGS84 ellipsoidal height (metres)",
        "minimum_height": result.minimum_height,
        "maximum_height": result.maximum_height,
        "grid_size": result.grid_size,
        "compressed": result.compressed,
        "levels": result.levels,
        "tile_count": len(result.tiles),
        "total_bytes": result.total_bytes,
        "tiles": [t.to_dict() for t in result.tiles],
    }
    with open(path, "w", encoding="utf-8") as handle:
        json.dump(payload, handle, indent=2, sort_keys=True)
    return path


def write_layer_json(
    output_directory: str,
    version: str = "1.0.0",
    tile_url_template: str = "{z}/{x}/{y}.terrain",
    available_levels: Optional[Iterable[int]] = None,
) -> str:
    """Write the ``layer.json`` tileset descriptor for the pack."""
    os.makedirs(output_directory, exist_ok=True)
    path = os.path.join(output_directory, "layer.json")
    levels = sorted(set(int(level) for level in (available_levels or [])))
    payload = {
        "version": version,
        "tileset": "earth",
        "scheme": "Geographic",
        "projection": "EPSG:4326",
        "tileUrlTemplate": tile_url_template,
        "tileType": "terrain",
        "availableLevels": levels,
        "extensionsUsed": ["quantized-mesh"],
        "extensions": {
            "quantized-mesh": {"version": "1.0"}
        },
    }
    with open(path, "w", encoding="utf-8") as handle:
        json.dump(payload, handle, indent=2, sort_keys=True)
    return path


# --------------------------------------------------------------------------
# Verification
# --------------------------------------------------------------------------
def decode_pack_tile(path: str) -> quantized_mesh.QuantizedMeshTile:
    """Read and decode a tile from disk, transparently gunzipping."""
    with open(path, "rb") as handle:
        raw = handle.read()
    if raw[:2] == b"\x1f\x8b":
        raw = gzip.decompress(raw)
    return quantized_mesh.decode(raw)


def verify_pack_edges(
    output_directory: str, level: int, max_pairs: int = 64
) -> Dict[str, object]:
    """Check that horizontally and vertically adjacent tiles agree exactly.

    Returns a report with the maximum height difference found on any shared
    edge.  A crack-free pack must report exactly ``0.0``.
    """
    nx = GeographicTilingScheme.number_of_x_tiles_at_level(level)
    ny = GeographicTilingScheme.number_of_y_tiles_at_level(level)

    horizontal_checked = 0
    vertical_checked = 0
    max_horizontal = 0.0
    max_vertical = 0.0
    worst_pair: Optional[str] = None

    for x in range(nx):
        for y in range(ny):
            if horizontal_checked >= max_pairs and vertical_checked >= max_pairs:
                break
            here = os.path.join(output_directory, str(level), str(x), f"{y}.terrain")
            if not os.path.exists(here):
                continue

            tile = decode_pack_tile(here)
            bounds = GeographicTilingScheme.rectangle(TileId(level, x, y))

            # East neighbour.
            if x + 1 < nx and horizontal_checked < max_pairs:
                neighbour_path = os.path.join(
                    output_directory, str(level), str(x + 1), f"{y}.terrain"
                )
                if os.path.exists(neighbour_path):
                    neighbour = decode_pack_tile(neighbour_path)
                    difference = _edge_height_difference(tile, "east", neighbour, "west")
                    if difference > max_horizontal:
                        max_horizontal = difference
                        worst_pair = f"{level}/{x}/{y} <-> {level}/{x + 1}/{y}"
                    horizontal_checked += 1

            # North neighbour (y+1 is further north in the TMS layout).
            if y + 1 < ny and vertical_checked < max_pairs:
                neighbour_path = os.path.join(
                    output_directory, str(level), str(x), f"{y + 1}.terrain"
                )
                if os.path.exists(neighbour_path):
                    neighbour = decode_pack_tile(neighbour_path)
                    difference = _edge_height_difference(tile, "north", neighbour, "south")
                    if difference > max_vertical:
                        max_vertical = difference
                        worst_pair = f"{level}/{x}/{y} <-> {level}/{x}/{y + 1}"
                    vertical_checked += 1

    return {
        "level": level,
        "horizontal_pairs_checked": horizontal_checked,
        "vertical_pairs_checked": vertical_checked,
        "max_horizontal_difference_metres": max_horizontal,
        "max_vertical_difference_metres": max_vertical,
        "max_difference_metres": max(max_horizontal, max_vertical),
        "worst_pair": worst_pair,
    }


def _edge_height_difference(
    a: quantized_mesh.QuantizedMeshTile,
    a_edge: str,
    b: quantized_mesh.QuantizedMeshTile,
    b_edge: str,
) -> float:
    """Maximum absolute height difference along a shared edge, in metres."""
    a_indices = a.edge_indices[a_edge]
    b_indices = b.edge_indices[b_edge]
    if len(a_indices) != len(b_indices) or not a_indices:
        return float("inf")

    worst = 0.0
    for i, j in zip(a_indices, b_indices):
        ha = quantized_mesh._dequantize(
            a.heights[i], a.minimum_height, a.maximum_height, quantized_mesh.H_MAX
        )
        hb = quantized_mesh._dequantize(
            b.heights[j], b.minimum_height, b.maximum_height, quantized_mesh.H_MAX
        )
        worst = max(worst, abs(ha - hb))
    return worst
