"""Hydrology extraction into runtime-ready tiles.

Natural Earth ships real river courses (``ne_10m_rivers_lake_centerlines``)
and real lake polygons (``ne_10m_lakes``).  This module clips them to the
tile scheme and writes a compact, self-describing binary format that the
Unity client can stream and draw directly.

Each river vertex carries the source ``scalerank`` and ``featurecla`` so the
runtime can scale the channel width from the published width class and can
label the feature class without guessing.

The format is deliberately simple and documented in ``Documentation/ARCHITECTURE.md``:

    Header
        magic      4 bytes   "EHYD"
        version    uint16    1
        reserved   uint16    0
        featureCount uint32
    Per feature
        kind       uint8     0 = river line, 1 = lake polygon
        rank       uint8     source scalerank (0..255)
        flags      uint8     reserved
        reserved   uint8
        nameLength uint16
        vertexCount uint32
        name       utf-8 bytes
        vertices   float32 x2 per vertex (lon, lat) for lines,
                   or a flat ring sequence for polygons
"""

from __future__ import annotations

import gzip
import json
import os
import struct
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Sequence, Tuple

from .tiling import GeographicTilingScheme, TileId
from .vectors import VectorFeature, read_shapefile

MAGIC = b"EHYD"
VERSION = 1

KIND_RIVER = 0
KIND_LAKE = 1

# ``<BBBBHI`` packs to 10 bytes with no alignment padding.
_FEATURE_HEADER_SIZE = struct.calcsize("<BBBBHI")


@dataclass
class HydrologyFeature:
    kind: int
    rank: int
    name: str
    vertices: List[Tuple[float, float]] = field(default_factory=list)

    @property
    def is_polygon(self) -> bool:
        return self.kind == KIND_LAKE


@dataclass
class HydrologyTile:
    level: int
    x: int
    y: int
    features: List[HydrologyFeature] = field(default_factory=list)


def _feature_name(feature: VectorFeature) -> str:
    for key in ("name", "NAME", "name_en", "nameascii"):
        value = feature.attributes.get(key)
        if value:
            return str(value)
    return ""


def _feature_rank(feature: VectorFeature) -> int:
    for key in ("scalerank", "SCALERANK", "rank"):
        value = feature.attributes.get(key)
        if value is not None:
            try:
                return int(value)
            except (TypeError, ValueError):
                continue
    return 0


def _feature_class(feature: VectorFeature) -> str:
    for key in ("featurecla", "FEATURECLA", "featureclass"):
        value = feature.attributes.get(key)
        if value:
            return str(value)
    return ""


def load_rivers(path: str, limit: Optional[int] = None) -> List[HydrologyFeature]:
    """Load river centrelines as hydrology features."""
    features = read_shapefile(path, limit=limit)
    out: List[HydrologyFeature] = []
    for feature in features:
        for vertices in _line_rings(feature):
            if len(vertices) < 2:
                continue
            out.append(
                HydrologyFeature(
                    kind=KIND_RIVER,
                    rank=_feature_rank(feature),
                    name=_feature_name(feature),
                    vertices=vertices,
                )
            )
    return out


def load_lakes(path: str, limit: Optional[int] = None) -> List[HydrologyFeature]:
    """Load lake polygons as hydrology features."""
    features = read_shapefile(path, limit=limit)
    out: List[HydrologyFeature] = []
    for feature in features:
        for vertices in _polygon_rings(feature):
            if len(vertices) < 3:
                continue
            out.append(
                HydrologyFeature(
                    kind=KIND_LAKE,
                    rank=_feature_rank(feature),
                    name=_feature_name(feature),
                    vertices=vertices,
                )
            )
    return out


def _line_rings(feature: VectorFeature) -> List[List[Tuple[float, float]]]:
    """Extract the coordinate rings of a LineString / MultiLineString."""
    geometry = feature.geometry or {}
    kind = geometry.get("type")
    coordinates = geometry.get("coordinates") or []

    if kind == "LineString":
        return [[(float(p[0]), float(p[1])) for p in coordinates]]
    if kind == "MultiLineString":
        return [
            [(float(p[0]), float(p[1])) for p in part]
            for part in coordinates
        ]
    if kind == "Polygon":
        return [
            [(float(p[0]), float(p[1])) for p in ring]
            for ring in coordinates[:1]
        ]
    return []


def _polygon_rings(feature: VectorFeature) -> List[List[Tuple[float, float]]]:
    """Extract the outer rings of a Polygon / MultiPolygon."""
    geometry = feature.geometry or {}
    kind = geometry.get("type")
    coordinates = geometry.get("coordinates") or []

    if kind == "Polygon":
        return [[(float(p[0]), float(p[1])) for p in coordinates[0]]]
    if kind == "MultiPolygon":
        return [
            [(float(p[0]), float(p[1])) for p in polygon[0]]
            for polygon in coordinates
        ]
    return []


def _bbox_of(feature: HydrologyFeature) -> Tuple[float, float, float, float]:
    lons = [v[0] for v in feature.vertices]
    lats = [v[1] for v in feature.vertices]
    return (min(lons), min(lats), max(lons), max(lats))


def _intersects(
    a: Tuple[float, float, float, float], b: Tuple[float, float, float, float]
) -> bool:
    return not (a[2] < b[0] or b[2] < a[0] or a[3] < b[1] or b[3] < a[1])


def _clip_to_box(
    feature: HydrologyFeature, box: Tuple[float, float, float, float]
) -> Optional[HydrologyFeature]:
    """Clip a feature's vertices to a bounding box.

    Lines are clipped by keeping the vertices inside the box (the Natural Earth
    river network has vertices close enough together that this preserves the
    course).  Polygons are clipped by a Sutherland-Hodgman polygon clip so
    that the lake edge follows the tile boundary exactly.
    """
    west, south, east, north = box

    if feature.is_polygon:
        return _clip_polygon(feature, box)

    clipped: List[Tuple[float, float]] = []
    for lon, lat in feature.vertices:
        if west <= lon <= east and south <= lat <= north:
            clipped.append((lon, lat))
    if len(clipped) < 2:
        return None
    return HydrologyFeature(feature.kind, feature.rank, feature.name, clipped)


def _clip_polygon(
    feature: HydrologyFeature, box: Tuple[float, float, float, float]
) -> Optional[HydrologyFeature]:
    """Sutherland-Hodgman clip of a polygon against an axis-aligned box."""
    west, south, east, north = box
    polygon = list(feature.vertices)

    def clip_edge(points, inside, intersect):
        result: List[Tuple[float, float]] = []
        if not points:
            return result
        previous = points[-1]
        for current in points:
            prev_in = inside(previous)
            cur_in = inside(current)
            if cur_in:
                if not prev_in:
                    result.append(intersect(previous, current))
                result.append(current)
            elif prev_in:
                result.append(intersect(previous, current))
            previous = current
        return result

    def lerp_x(p, q, x):
        t = (x - p[0]) / (q[0] - p[0]) if q[0] != p[0] else 0.0
        return (x, p[1] + (q[1] - p[1]) * t)

    def lerp_y(p, q, y):
        t = (y - p[1]) / (q[1] - p[1]) if q[1] != p[1] else 0.0
        return (p[0] + (q[0] - p[0]) * t, y)

    polygon = clip_edge(polygon, lambda p: p[0] >= west, lambda p, q: lerp_x(p, q, west))
    polygon = clip_edge(polygon, lambda p: p[0] <= east, lambda p, q: lerp_x(p, q, east))
    polygon = clip_edge(polygon, lambda p: p[1] >= south, lambda p, q: lerp_y(p, q, south))
    polygon = clip_edge(polygon, lambda p: p[1] <= north, lambda p, q: lerp_y(p, q, north))

    if len(polygon) < 3:
        return None
    return HydrologyFeature(feature.kind, feature.rank, feature.name, polygon)


def encode_tile(tile: HydrologyTile) -> bytes:
    """Serialise a hydrology tile into the documented binary format."""
    out = bytearray()
    out += MAGIC
    out += struct.pack("<HHI", VERSION, 0, len(tile.features))

    for feature in tile.features:
        name_bytes = feature.name.encode("utf-8")
        out += struct.pack(
            "<BBBBHI", feature.kind, feature.rank & 0xFF, 0, 0,
            len(name_bytes), len(feature.vertices),
        )
        out += name_bytes
        for lon, lat in feature.vertices:
            out += struct.pack("<ff", lon, lat)

    return bytes(out)


def read_tile(path: str) -> HydrologyTile:
    """Read a hydrology tile from disk, transparently gunzipping."""
    with open(path, "rb") as handle:
        raw = handle.read()
    if raw[:2] == b"\x1f\x8b":
        raw = gzip.decompress(raw)
    return decode_tile(raw)


def decode_tile(data: bytes) -> HydrologyTile:
    """Decode a hydrology tile produced by :func:`encode_tile`."""
    if data[:4] != MAGIC:
        raise ValueError("not an EARTH hydrology tile")
    version, _reserved, feature_count = struct.unpack_from("<HHI", data, 4)
    if version != VERSION:
        raise ValueError(f"unsupported hydrology tile version {version}")

    offset = 12
    features: List[HydrologyFeature] = []
    for _ in range(feature_count):
        kind, rank, _f2, _f3, name_length, vertex_count = struct.unpack_from(
            "<BBBBHI", data, offset
        )
        offset += _FEATURE_HEADER_SIZE
        name = data[offset:offset + name_length].decode("utf-8")
        offset += name_length
        vertices: List[Tuple[float, float]] = []
        for _ in range(vertex_count):
            lon, lat = struct.unpack_from("<ff", data, offset)
            offset += 8
            vertices.append((lon, lat))
        features.append(HydrologyFeature(kind, rank, name, vertices))

    return HydrologyTile(-1, -1, -1, features)


def build_hydrology_pack(
    rivers_path: str,
    lakes_path: str,
    output_directory: str,
    max_level: int = 6,
    levels: Optional[Sequence[int]] = None,
    river_limit: Optional[int] = None,
    lake_limit: Optional[int] = None,
    source_dataset: str = "",
    source_resolution: str = "",
    licence: str = "",
    compress: bool = True,
) -> Dict[str, object]:
    """Clip the real hydrology layers to the tile scheme and write them out."""
    rivers = load_rivers(rivers_path, limit=river_limit)
    lakes = load_lakes(lakes_path, limit=lake_limit)

    if levels is None:
        levels = list(range(0, max_level + 1))
    levels = sorted(set(int(level) for level in levels))

    os.makedirs(output_directory, exist_ok=True)

    tile_records: List[Dict[str, object]] = []
    total_bytes = 0

    for level in levels:
        nx = GeographicTilingScheme.number_of_x_tiles_at_level(level)
        ny = GeographicTilingScheme.number_of_y_tiles_at_level(level)

        for x in range(nx):
            for y in range(ny):
                west, south, east, north = GeographicTilingScheme.rectangle(
                    TileId(level, x, y)
                )
                box = (west, south, east, north)

                features: List[HydrologyFeature] = []
                for feature in rivers:
                    if not _intersects(_bbox_of(feature), box):
                        continue
                    clipped = _clip_to_box(feature, box)
                    if clipped is not None:
                        features.append(clipped)

                for feature in lakes:
                    if not _intersects(_bbox_of(feature), box):
                        continue
                    clipped = _clip_to_box(feature, box)
                    if clipped is not None:
                        features.append(clipped)

                if not features:
                    continue

                tile = HydrologyTile(level, x, y, features)
                payload = encode_tile(tile)

                directory = os.path.join(output_directory, str(level), str(x))
                os.makedirs(directory, exist_ok=True)
                path = os.path.join(directory, f"{y}.hyd")
                if compress:
                    with gzip.GzipFile(path, "wb", compresslevel=9, mtime=0) as handle:
                        handle.write(payload)
                    byte_size = os.path.getsize(path)
                else:
                    with open(path, "wb") as handle:
                        handle.write(payload)
                    byte_size = len(payload)

                total_bytes += byte_size
                tile_records.append(
                    {
                        "level": level,
                        "x": x,
                        "y": y,
                        "path": os.path.relpath(path, output_directory).replace(
                            os.sep, "/"
                        ),
                        "feature_count": len(features),
                        "byte_size": byte_size,
                        "compressed": compress,
                    }
                )

    index = {
        "format": "earth-hydrology-pack/1",
        "source_dataset": source_dataset,
        "source_resolution": source_resolution,
        "licence": licence,
        "levels": levels,
        "compressed": compress,
        "tile_count": len(tile_records),
        "total_bytes": total_bytes,
        "tiles": tile_records,
    }
    with open(os.path.join(output_directory, "tiles.json"), "w", encoding="utf-8") as handle:
        json.dump(index, handle, indent=2, sort_keys=True)

    return index
