"""Geodetic quadtree tiling scheme for the EARTH terrain pyramid.

The scheme is **Cesium's ``GeographicTilingScheme``** so that the tiles
produced by this pipeline can be served directly by a Cesium terrain
endpoint (``layer.json`` + ``{z}/{x}/{y}.terrain``) and consumed by
Cesium for Unity or any other quantized-mesh client, while the same
identifiers are used by the Unity runtime streamer.

Properties
----------
* Level 0 contains 2 tiles (the western and eastern hemisphere).
* Level ``z`` contains ``2^(z+1)`` columns by ``2^z`` rows.
* Tiles are equal in *geographic* extent (degrees), not in metres; tiles
  narrow towards the poles.  This is the correct behaviour for a global
  geodetic dataset and keeps the antimeridian and both poles representable
  without distortion artefacts in the elevation values themselves.
* ``x`` increases eastwards, ``y`` increases northwards (TMS convention).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Iterator, List, Tuple

from .geodesy import wrap_longitude

Rectangle = Tuple[float, float, float, float]  # (west, south, east, north)


@dataclass(frozen=True)
class TileId:
    """Address of a tile in the geodetic quadtree."""

    level: int
    x: int
    y: int

    def __str__(self) -> str:  # pragma: no cover - trivial
        return f"{self.level}/{self.x}/{self.y}"

    @property
    def key(self) -> str:
        """Stable textual key, used for cache keys and deterministic hashing."""
        return f"{self.level}_{self.x}_{self.y}"

    @property
    def parent(self) -> "TileId":
        if self.level == 0:
            raise ValueError("level 0 tiles have no parent")
        return TileId(self.level - 1, self.x >> 1, self.y >> 1)

    @property
    def children(self) -> List["TileId"]:
        return [
            TileId(self.level + 1, self.x * 2 + dx, self.y * 2 + dy)
            for dx in (0, 1)
            for dy in (0, 1)
        ]

    def is_ancestor_of(self, other: "TileId") -> bool:
        """True when ``self`` is a strict ancestor of ``other``."""
        if self.level >= other.level:
            return False
        scale = 1 << (other.level - self.level)
        return (other.x // scale == self.x) and (other.y // scale == self.y)

    @property
    def hash_seed(self) -> int:
        """A stable 32-bit seed derived from the tile address.

        Used to seed deterministic vegetation and detail placement so that a
        tile always regenerates identically for a given data version.
        """
        h = 2166136261
        for value in (self.level, self.x, self.y):
            h ^= value & 0xFFFFFFFF
            h = (h * 16777619) & 0xFFFFFFFF
        return h


class GeographicTilingScheme:
    """Cesium-compatible geographic (EPSG:4326) quadtree."""

    name = "Geographic"
    projection = "EPSG:4326"

    @staticmethod
    def number_of_x_tiles_at_level(level: int) -> int:
        return 2 << level  # 2^(level+1)

    @staticmethod
    def number_of_y_tiles_at_level(level: int) -> int:
        return 1 << level  # 2^level

    @classmethod
    def rectangle(cls, tile: TileId) -> Rectangle:
        """Return the ``(west, south, east, north)`` bounds of a tile."""
        if tile.level < 0:
            raise ValueError("level must be >= 0")
        nx = cls.number_of_x_tiles_at_level(tile.level)
        ny = cls.number_of_y_tiles_at_level(tile.level)
        width = 360.0 / nx
        height = 180.0 / ny
        west = -180.0 + tile.x * width
        south = -90.0 + tile.y * height
        return (west, south, west + width, south + height)

    @classmethod
    def tile_for_point(cls, lat: float, lon: float, level: int) -> TileId:
        """Tile containing a geographic point at a given level."""
        nx = cls.number_of_x_tiles_at_level(level)
        ny = cls.number_of_y_tiles_at_level(level)
        lon_w = wrap_longitude(lon)
        x = int(math.floor((lon_w + 180.0) / 360.0 * nx))
        y = int(math.floor((lat + 90.0) / 180.0 * ny))
        x = max(0, min(nx - 1, x))
        y = max(0, min(ny - 1, y))
        return TileId(level, x, y)

    @classmethod
    def tile_containing(cls, parent: TileId, lat: float, lon: float) -> TileId:
        """Child of ``parent`` that contains the given point."""
        for child in parent.children:
            w, s, e, n = cls.rectangle(child)
            lon_w = wrap_longitude(lon)
            if w <= lon_w < e and s <= lat < n:
                return child
        # Numeric edge case exactly on the eastern edge of the last tile.
        return parent.children[-1]

    @classmethod
    def ancestors(cls, tile: TileId) -> Iterator[TileId]:
        """Yield the tile and all of its ancestors, coarsest last."""
        current = tile
        while True:
            yield current
            if current.level == 0:
                return
            current = current.parent

    @classmethod
    def covering_tiles(
        cls, west: float, south: float, east: float, north: float, level: int
    ) -> List[TileId]:
        """All tiles at ``level`` intersecting a geographic bounding box."""
        nx = cls.number_of_x_tiles_at_level(level)
        ny = cls.number_of_y_tiles_at_level(level)
        width = 360.0 / nx
        height = 180.0 / ny

        x0 = int(math.floor((west + 180.0) / width))
        x1 = int(math.floor((east + 180.0) / width))
        y0 = int(math.floor((south + 90.0) / height))
        y1 = int(math.floor((north + 90.0) / height))

        x0 = max(0, min(nx - 1, x0))
        x1 = max(0, min(nx - 1, x1))
        y0 = max(0, min(ny - 1, y0))
        y1 = max(0, min(ny - 1, y1))

        out: List[TileId] = []
        for x in range(x0, x1 + 1):
            for y in range(y0, y1 + 1):
                out.append(TileId(level, x, y))
        return out

    @classmethod
    def tile_count_at_level(cls, level: int) -> int:
        return cls.number_of_x_tiles_at_level(level) * cls.number_of_y_tiles_at_level(level)
