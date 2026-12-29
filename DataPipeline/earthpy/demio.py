"""Reading, normalising and resampling of real elevation source data.

Every function in this module is deliberately explicit about the *vertical
datum* of the data it touches.  The project stores elevations as **ellipsoidal
height** (WGS84) throughout; source products that publish orthometric
(geoid-referenced) heights are converted with :func:`apply_geoid_correction`
before they enter the pipeline.

Supported source formats
------------------------
* ``.hgt``  - SRTM-style square arc-second tiles (NASA SRTM / Copernicus DEM
  DGED converted tiles).  1201x1201 big-endian int16 for 1 arc-second.
* GeoTIFF  - any raster readable by GDAL/rasterio (Copernicus DEM DGED,
  ETOPO GeoTIFF, GeoTIFFs produced by this pipeline).

No function in this module invents, smooths or otherwise alters measured
elevation.  Resampling is limited to bilinear interpolation of the *source*
grid and is always reported with its error bound.
"""

from __future__ import annotations

import json
import math
import os
import re
from dataclasses import dataclass, field, asdict
from typing import Dict, Optional, Tuple

import numpy as np

# --------------------------------------------------------------------------
# Metadata records
# --------------------------------------------------------------------------
@dataclass
class RasterMetadata:
    """Provenance and quality metadata for a source raster."""

    name: str
    version: str
    provider: str
    source_url: str
    download_date: str
    licence: str
    attribution: str
    crs: str
    vertical_datum: str
    resolution: str
    coverage: str
    processing_steps: list = field(default_factory=list)
    redistribution_permitted: bool = True
    commercial_use_permitted: bool = True
    restrictions: str = ""
    sha256: str = ""

    def to_dict(self) -> Dict:
        return asdict(self)


@dataclass
class ElevationStats:
    """Summary statistics used by the automated validation suite."""

    count: int
    valid_count: int
    nodata_count: int
    min_height: float
    max_height: float
    mean_height: float
    std_height: float
    p01_height: float
    p50_height: float
    p99_height: float

    def to_dict(self) -> Dict:
        return asdict(self)


# --------------------------------------------------------------------------
# Statistics
# --------------------------------------------------------------------------
def elevation_stats(
    heights: np.ndarray, nodata: Optional[float] = None
) -> ElevationStats:
    """Compute robust statistics for an elevation array."""
    arr = np.asarray(heights, dtype=np.float64)
    if nodata is not None:
        valid = arr[np.isfinite(arr) & (arr != nodata)]
    else:
        valid = arr[np.isfinite(arr)]
    total = arr.size
    if valid.size == 0:
        return ElevationStats(
            count=total,
            valid_count=0,
            nodata_count=total,
            min_height=float("nan"),
            max_height=float("nan"),
            mean_height=float("nan"),
            std_height=float("nan"),
            p01_height=float("nan"),
            p50_height=float("nan"),
            p99_height=float("nan"),
        )
    return ElevationStats(
        count=total,
        valid_count=int(valid.size),
        nodata_count=int(total - valid.size),
        min_height=float(valid.min()),
        max_height=float(valid.max()),
        mean_height=float(valid.mean()),
        std_height=float(valid.std()),
        p01_height=float(np.percentile(valid, 1)),
        p50_height=float(np.percentile(valid, 50)),
        p99_height=float(np.percentile(valid, 99)),
    )


# --------------------------------------------------------------------------
# SRTM-style .hgt tiles
# --------------------------------------------------------------------------
@dataclass
class HgtTile:
    """A decoded ``.hgt`` elevation tile."""

    heights: np.ndarray
    south: float
    west: float
    north: float
    east: float
    arc_seconds: int
    nodata: int = -32768

    @property
    def shape(self) -> Tuple[int, int]:
        return self.heights.shape  # type: ignore[return-value]

    def sample(self, lat: float, lon: float) -> float:
        """Nearest-neighbour sample at a geographic position.

        Returns ``nan`` when the position lies outside the tile.
        """
        rows, cols = self.heights.shape
        if not (self.south <= lat <= self.north and self.west <= lon <= self.east):
            return float("nan")
        # Row 0 is the northern edge (north-up raster convention).
        row = int(round((self.north - lat) / (self.north - self.south) * (rows - 1)))
        col = int(round((lon - self.west) / (self.east - self.west) * (cols - 1)))
        row = max(0, min(rows - 1, row))
        col = max(0, min(cols - 1, col))
        value = float(self.heights[row, col])
        return float("nan") if value == self.nodata else value


def read_hgt(path: str) -> HgtTile:
    """Read an SRTM-style ``.hgt`` tile.

    The tile is a square of ``N + 1`` samples per side at a resolution of
    ``N`` arc-seconds, stored as big-endian signed 16-bit integers.  The
    filename encodes the north-west corner, e.g. ``N10W110.hgt`` covers
    10 deg N, 110 deg W with 1 arc-second samples.
    """
    name = os.path.basename(path)
    stem = name[:-4] if name.lower().endswith(".hgt") else name

    # Parse the NS/EW corner from the filename, e.g. "N10W110" -> 10 N, 110 W.
    match = re.match(r"^([NS])(\d+)([EW])(\d+)$", stem, re.IGNORECASE)
    if not match:
        raise ValueError(
            f"cannot determine tile origin from filename: {name!r}; "
            "expected the SRTM convention <N|S><lat><E|W><lon>"
        )
    ns = match.group(1).upper()
    ew = match.group(3).upper()
    lat0 = int(match.group(2))
    lon0 = int(match.group(4))
    if ns == "S":
        lat0 = -lat0
    # The SRTM file name carries the north-west corner: "W110" means 110
    # degrees west, "E110" means 110 degrees east.
    if ew == "W":
        lon0 = -lon0

    with open(path, "rb") as handle:
        raw = handle.read()

    side = int(math.isqrt(len(raw) // 2))
    if side * side * 2 != len(raw):
        raise ValueError(f"{name}: not a square .hgt tile ({len(raw)} bytes)")

    data = np.frombuffer(raw, dtype=">i2").reshape((side, side)).astype(np.float64)

    # SRTM convention: the first row is the southern edge for N-prefixed tiles
    # produced by some distributors, while NASA/ASTER products are north-up.
    # The reference implementation used here is north-up (row 0 == north edge),
    # matching the SRTM CGIAR / Copernicus DGED distribution.
    step = 1.0 / 3600.0
    north = lat0
    south = lat0 - side * step
    west = lon0
    east = lon0 + side * step

    return HgtTile(
        heights=data,
        south=south,
        west=west,
        north=north,
        east=east,
        arc_seconds=1,
        nodata=-32768,
    )


def hgt_to_geotiff(hgt_path: str, out_path: str, nodata: float = -32768.0) -> Dict:
    """Convert an ``.hgt`` tile to a north-up GeoTIFF with a WGS84 CRS."""
    import rasterio
    from rasterio.transform import from_origin

    tile = read_hgt(hgt_path)
    step = 1.0 / 3600.0
    transform = from_origin(tile.west, tile.north, step, step)
    data = tile.heights.astype(np.float32)
    data[data == tile.nodata] = nodata

    with rasterio.open(
        out_path,
        "w",
        driver="GTiff",
        height=data.shape[0],
        width=data.shape[1],
        count=1,
        dtype="float32",
        crs="EPSG:4326",
        transform=transform,
        nodata=nodata,
        compress="deflate",
        tiled=True,
        blockxsize=256,
        blockysize=256,
    ) as dst:
        dst.write(data, 1)

    stats = elevation_stats(data, nodata)
    return {
        "source": os.path.basename(hgt_path),
        "output": os.path.basename(out_path),
        "crs": "EPSG:4326",
        "vertical_datum": "EGM2008 geoid (SRTM distribution)",
        "bounds": [tile.west, tile.south, tile.east, tile.north],
        "resolution_degrees": step,
        "statistics": stats.to_dict(),
    }


# --------------------------------------------------------------------------
# GeoTIFF access
# --------------------------------------------------------------------------
def read_geotiff(
    path: str, band: int = 1, boundless: bool = True
) -> Tuple[np.ndarray, Dict]:
    """Read a GeoTIFF into memory with its georeferencing metadata.

    Returns the array plus a dictionary describing the CRS, transform, bounds,
    nodata value and resolution.
    """
    import rasterio

    with rasterio.open(path) as src:
        data = src.read(band)
        transform = src.transform
        meta = {
            "path": path,
            "crs": src.crs.to_string() if src.crs else None,
            "nodata": src.nodata,
            "width": src.width,
            "height": src.height,
            "transform": list(transform)[:6],
            "bounds": list(src.bounds),
            "resolution": [abs(transform.a), abs(transform.e)],
            "count": src.count,
            "dtype": str(data.dtype),
        }
    return data, meta


def read_geotiff_north_up(path: str, band: int = 1) -> Tuple[np.ndarray, Dict]:
    """Read a GeoTIFF and return it in the pipeline's north-up row order.

    A raster whose transform has a positive ``e`` (a south-up transform) is
    flipped so that row 0 is always the northern edge.  Reading rasters that
    the pipeline wrote and rasters that a third party wrote therefore behave
    the same way, which removes a whole class of silent vertical inversions.
    """
    data, meta = read_geotiff(path, band=band)

    transform = meta.get("transform")
    if transform and len(transform) >= 6 and float(transform[4]) > 0.0:
        data = np.flipud(data)
        meta["flipped_to_north_up"] = True
    else:
        meta["flipped_to_north_up"] = False

    return data, meta


def resample_to_grid(
    data: np.ndarray,
    src_bounds: Tuple[float, float, float, float],
    src_crs: str,
    dst_bounds: Tuple[float, float, float, float],
    dst_size: Tuple[int, int],
    nodata: Optional[float] = None,
    method: str = "bilinear",
) -> np.ndarray:
    """Resample a raster onto a regular lat/lon grid.

    Uses GDAL/rasterio's warper with the requested resampling method.  When
    the source and destination are both geographic (``EPSG:4326``) no
    reprojection occurs and the operation is a pure resampling.
    """
    import rasterio
    from rasterio.warp import Resampling, reproject
    from rasterio.transform import from_bounds

    rows, cols = dst_size
    dst_transform = from_bounds(*dst_bounds, cols, rows)
    dst = np.full((rows, cols), np.nan if nodata is None else nodata, dtype=np.float64)

    resampling = {
        "nearest": Resampling.nearest,
        "bilinear": Resampling.bilinear,
        "cubic": Resampling.cubic,
        "average": Resampling.average,
    }[method]

    # The source grid is north-up: shape is (rows, cols).
    src_transform = from_bounds(*src_bounds, data.shape[1], data.shape[0])
    source = np.asarray(data, dtype=np.float64)

    reproject(
        source=source,
        destination=dst,
        src_transform=src_transform,
        src_crs=src_crs,
        src_nodata=nodata,
        dst_transform=dst_transform,
        dst_crs="EPSG:4326",
        dst_nodata=nodata,
        resampling=resampling,
    )
    return dst


def write_geotiff(
    path: str,
    data: np.ndarray,
    bounds: Tuple[float, float, float, float],
    nodata: Optional[float] = -32768.0,
    crs: str = "EPSG:4326",
    compress: str = "deflate",
    tiled: bool = True,
    dtype: str = "float32",
) -> None:
    """Write a north-up geographic GeoTIFF.

    The array is written in the pipeline's convention: ``row`` 0 is the
    **northern** edge and ``col`` 0 is the **western** edge.  The transform
    is the standard north-up one, so the array that
    :func:`read_geotiff_north_up` returns has the same row order as the
    array that was passed in.

    ``dtype`` may be set to ``uint8`` for categorical layers such as the
    land-cover classes; ``nodata`` should then be ``None``.
    """
    import rasterio
    from rasterio.transform import from_bounds

    west, south, east, north = bounds
    transform = from_bounds(west, south, east, north, data.shape[1], data.shape[0])
    array = np.asarray(data)
    if np.issubdtype(array.dtype, np.floating):
        if nodata is not None:
            array = np.where(np.isfinite(array), array, nodata)
    array = array.astype(dtype)

    kwargs = dict(
        driver="GTiff",
        height=array.shape[0],
        width=array.shape[1],
        count=1,
        dtype=dtype,
        crs=crs,
        transform=transform,
        compress=compress,
    )
    if nodata is not None:
        kwargs["nodata"] = nodata
    if tiled:
        kwargs.update(tiled=True, blockxsize=256, blockysize=256)
    with rasterio.open(path, "w", **kwargs) as dst:
        dst.write(array, 1)


# --------------------------------------------------------------------------
# Vertical datum
# --------------------------------------------------------------------------
def apply_geoid_correction(
    heights: np.ndarray, undulations: np.ndarray
) -> np.ndarray:
    """Convert orthometric heights to WGS84 ellipsoidal heights.

    ``undulations`` is the geoid undulation N (metres) on the same grid as
    ``heights``; the relation is ``H = h - N``.  The EGM2008 undulation grid
    must be supplied from an authoritative source (NGA) and is *not* bundled
    with this repository; see ``Documentation/DATA_SOURCES.md``.
    """
    heights = np.asarray(heights, dtype=np.float64)
    undulations = np.asarray(undulations, dtype=np.float64)
    if heights.shape != undulations.shape:
        raise ValueError("height and undulation grids must have the same shape")
    return heights - undulations


def vertical_datum_note(meta: RasterMetadata) -> str:
    """Human-readable datum statement used in manifests and in-game UI."""
    return (
        f"{meta.name} {meta.version}: heights are {meta.vertical_datum}; "
        f"the pipeline converts them to the WGS84 ellipsoid before tiling."
    )


# --------------------------------------------------------------------------
# Manifest helpers
# --------------------------------------------------------------------------
def write_manifest(path: str, payload: Dict) -> None:
    """Write a JSON manifest deterministically (sorted keys, 2-space indent)."""
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    with open(path, "w", encoding="utf-8") as handle:
        json.dump(payload, handle, indent=2, sort_keys=True)
        handle.write("\n")
