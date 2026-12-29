"""Imagery data-pack generation.

Builds a multi-resolution JPEG pyramid from a real raster (the Natural Earth
global shaded-relief / ocean bathymetry shading product) using the same
geographic tile scheme as the terrain pack, so the runtime can stream imagery
that lines up with the terrain.

The imagery is strictly an **appearance** layer.  It never contributes
elevation; the terrain pack remains the only source of height.
"""

from __future__ import annotations

import json
import math
import os
from dataclasses import asdict, dataclass, field
from typing import Dict, List, Optional, Sequence, Tuple

import numpy as np

from .demio import read_geotiff, read_geotiff_north_up
from .tiling import GeographicTilingScheme, TileId

Rectangle = Tuple[float, float, float, float]


@dataclass
class ImageryTileRecord:
    level: int
    x: int
    y: int
    path: str
    west: float
    south: float
    east: float
    north: float
    pixel_width: int
    pixel_height: int
    byte_size: int
    source_dataset: str
    source_resolution: str
    licence: str

    def to_dict(self) -> Dict:
        return asdict(self)


@dataclass
class ImageryPackResult:
    output_directory: str
    tiles: List[ImageryTileRecord] = field(default_factory=list)
    levels: List[int] = field(default_factory=list)
    source_dataset: str = ""
    source_resolution: str = ""
    licence: str = ""
    total_bytes: int = 0

    def to_dict(self) -> Dict:
        return {
            "output_directory": self.output_directory,
            "levels": list(self.levels),
            "source_dataset": self.source_dataset,
            "source_resolution": self.source_resolution,
            "licence": self.licence,
            "tile_count": len(self.tiles),
            "total_bytes": self.total_bytes,
            "tiles": [t.to_dict() for t in self.tiles],
        }


def build_imagery_pack(
    raster_path: str,
    output_directory: str,
    max_level: int = 4,
    tile_pixels: int = 256,
    levels: Optional[Sequence[int]] = None,
    region: Optional[Rectangle] = None,
    source_dataset: str = "",
    source_resolution: str = "",
    licence: str = "",
    quality: int = 85,
) -> ImageryPackResult:
    """Build a JPEG imagery pyramid from a real raster.

    Parameters
    ----------
    raster_path:
        GeoTIFF of the appearance layer.
    output_directory:
        Root of the pack; tiles are written to ``<root>/<level>/<x>/<y>.jpg``.
    max_level / levels:
        Levels to generate.
    tile_pixels:
        Edge length of each tile in pixels.
    region:
        Optional ``(west, south, east, north)`` limiting the tiles produced.
    """
    from PIL import Image  # Pillow ships with rasterio's wheel stack.

    grid, meta = read_geotiff_north_up(raster_path)
    grid = np.asarray(grid)
    src_bounds: Rectangle = tuple(meta["bounds"])  # type: ignore[assignment]

    # Normalise to 8-bit RGB.  The Natural Earth relief product is already
    # 8-bit greyscale; expanding it to RGB keeps the encoder simple.
    if grid.dtype != np.uint8:
        finite = grid[np.isfinite(grid)]
        if finite.size == 0:
            raise ValueError("imagery raster contains no finite values")
        low = float(finite.min())
        high = float(finite.max())
        if high <= low:
            high = low + 1.0
        scaled = np.clip((grid.astype(np.float64) - low) / (high - low), 0.0, 1.0)
        grid = (scaled * 255.0).astype(np.uint8)

    if grid.ndim == 2:
        grid = np.repeat(grid[:, :, None], 3, axis=2)
    elif grid.shape[2] == 1:
        grid = np.repeat(grid, 3, axis=2)
    elif grid.shape[2] >= 3:
        grid = grid[:, :, :3]

    image = Image.fromarray(grid, mode="RGB")

    if levels is None:
        levels = list(range(0, max_level + 1))
    levels = sorted(set(int(level) for level in levels))

    os.makedirs(output_directory, exist_ok=True)

    result = ImageryPackResult(
        output_directory=output_directory,
        levels=list(levels),
        source_dataset=source_dataset,
        source_resolution=source_resolution,
        licence=licence,
    )

    for level in levels:
        if region is None:
            nx = GeographicTilingScheme.number_of_x_tiles_at_level(level)
            ny = GeographicTilingScheme.number_of_y_tiles_at_level(level)
            tiles = [TileId(level, x, y) for x in range(nx) for y in range(ny)]
        else:
            tiles = GeographicTilingScheme.covering_tiles(*region, level)

        for tile in tiles:
            west, south, east, north = GeographicTilingScheme.rectangle(tile)
            patch = _crop_world(image, src_bounds, (west, south, east, north),
                                tile_pixels)

            directory = os.path.join(output_directory, str(level), str(tile.x))
            os.makedirs(directory, exist_ok=True)
            path = os.path.join(directory, f"{tile.y}.jpg")
            patch.save(path, format="JPEG", quality=quality, optimize=True)

            result.tiles.append(
                ImageryTileRecord(
                    level=level,
                    x=tile.x,
                    y=tile.y,
                    path=os.path.relpath(path, output_directory).replace(os.sep, "/"),
                    west=west,
                    south=south,
                    east=east,
                    north=north,
                    pixel_width=patch.width,
                    pixel_height=patch.height,
                    byte_size=os.path.getsize(path),
                    source_dataset=source_dataset,
                    source_resolution=source_resolution,
                    licence=licence,
                )
            )
            result.total_bytes += result.tiles[-1].byte_size

    index_path = os.path.join(output_directory, "tiles.json")
    with open(index_path, "w", encoding="utf-8") as handle:
        json.dump(result.to_dict(), handle, indent=2, sort_keys=True)

    return result


def _crop_world(image, src_bounds: Rectangle, tile_bounds: Rectangle, pixels: int):
    """Crop a geographic rectangle out of a world raster and resize it."""
    from PIL import Image

    west, south, east, north = tile_bounds
    swest, ssouth, seast, snorth = src_bounds

    img_w, img_h = image.size

    x0 = (west - swest) / (seast - swest) * img_w
    x1 = (east - swest) / (seast - swest) * img_w
    # The source raster is north-up, so image row 0 is the northern edge.
    y0 = (snorth - north) / (snorth - ssouth) * img_h
    y1 = (snorth - south) / (snorth - ssouth) * img_h

    x0 = max(0.0, min(float(img_w), x0))
    x1 = max(0.0, min(float(img_w), x1))
    y0 = max(0.0, min(float(img_h), y0))
    y1 = max(0.0, min(float(img_h), y1))

    if x1 - x0 < 1.0 or y1 - y0 < 1.0:
        return Image.new("RGB", (pixels, pixels), (0, 0, 0))

    patch = image.crop((int(x0), int(y0), int(x1), int(y1)))
    patch = patch.resize((pixels, pixels), Image.LANCZOS)
    return patch
