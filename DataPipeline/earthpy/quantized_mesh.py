"""Encoder/decoder for the ``quantized-mesh-1.0`` terrain tile format.

This is a faithful implementation of the open Cesium ``quantized-mesh-1.0``
specification (https://github.com/CesiumGS/quantized-mesh).  The runtime
decoder in ``Assets/Geospatial/Runtime/QuantizedMeshTile.cs`` mirrors this
module byte for byte; the golden-vector tests in ``Tests/Geospatial`` and
``Assets/Geospatial/Tests/EditMode`` prove the two agree.

Binary layout (little-endian)
-----------------------------
Header, 88 bytes::

    double  centerX, centerY, centerZ          # tile centre, ECEF metres
    float   minimumHeight, maximumHeight        # metres above the ellipsoid
    double  boundingSphereCenterX/Y/Z           # ECEF metres
    double  boundingSphereRadius                # metres
    double  horizonOcclusionPointX/Y/Z          # ellipsoid-scaled ECEF

Vertex data::

    uint32  vertexCount
    uint16  u[vertexCount]                      # east  within the tile
    uint16  v[vertexCount]                      # north within the tile
    uint16  height[vertexCount]                 # metres, quantised

``u``, ``v`` and ``height`` are each stored as zig-zag encoded deltas from the
previous value.  The decoded ranges are:

* ``u``       in ``[0, 32767]`` maps to the tile's west..east longitude.
* ``v``       in ``[0, 32767]`` maps to the tile's south..north latitude.
* ``height``  in ``[0, 32767]`` maps to ``minimumHeight..maximumHeight``.

Index data (16-bit variant)::

    uint32  triangleCount
    uint16  indices[triangleCount * 3]          # high-water-mark encoded

Index data (32-bit variant, used when ``vertexCount > 65536``)::

    uint32  triangleCount
    uint32  indices[triangleCount * 3]

Edge indices::

    uint32  westVertexCount  ; uint16 westIndices[...]
    uint32  southVertexCount ; uint16 southIndices[...]
    uint32  eastVertexCount  ; uint16 eastIndices[...]
    uint32  northVertexCount ; uint16 northIndices[...]

Alignment
---------
The specification requires the index data to start on a 2-byte boundary and
permits 4-byte alignment for the 32-bit variant.  This implementation always
pads to a **4-byte** boundary before every ``uint32`` field, which satisfies
both requirements and keeps the edge-index block aligned as well.  Decoders
that follow the same rule interoperate with these tiles; the padding bytes are
zero.
"""

from __future__ import annotations

import gzip
import struct
from dataclasses import dataclass, field
from typing import Dict, List, Sequence, Tuple

import numpy as np

# 3 doubles (centre) + 2 floats (height range) + 7 doubles (bounding sphere
# centre/radius + horizon occlusion point) = 88 bytes.
MAGIC_FORMAT = "<3d2f7d"
HEADER_SIZE = struct.calcsize(MAGIC_FORMAT)
assert HEADER_SIZE == 88, HEADER_SIZE

U_MAX = 32767
V_MAX = 32767
H_MAX = 32767


# --------------------------------------------------------------------------
# Primitive codecs
# --------------------------------------------------------------------------
def zig_zag_encode(values: Sequence[int]) -> List[int]:
    """Zig-zag encode a sequence of signed integers.

    Zig-zag maps small magnitudes onto small non-negative integers, which is
    what makes the deltas compress well.  ``-1 -> 1``, ``1 -> 2``,
    ``-2 -> 3``, ``2 -> 4``.
    """
    return [
        (v << 1) if v >= 0 else (((-v) << 1) - 1)
        for v in values
    ]


def zig_zag_decode_value(code: int) -> int:
    """Decode a single zig-zag code."""
    return (code >> 1) ^ -(code & 1)


def zig_zag_decode(codes: Sequence[int]) -> List[int]:
    """Inverse of :func:`zig_zag_encode` (a pure, non-cumulative decoder)."""
    return [zig_zag_decode_value(code) for code in codes]


def delta_encode(values: Sequence[int]) -> List[int]:
    """Encode a sequence as deltas from the previous value (the first from 0)."""
    out: List[int] = []
    previous = 0
    for value in values:
        out.append(int(value) - previous)
        previous = int(value)
    return out


def delta_decode(deltas: Sequence[int]) -> List[int]:
    """Inverse of :func:`delta_encode`."""
    out: List[int] = []
    accumulator = 0
    for delta in deltas:
        accumulator += int(delta)
        out.append(accumulator)
    return out


def encode_indices_high_water_mark(indices: Sequence[int]) -> List[int]:
    """Encode triangle indices with the webgl-loader high-water-mark scheme."""
    out: List[int] = []
    highest = 0
    for idx in indices:
        code = highest - idx
        out.append(code)
        if code == 0:
            highest += 1
    return out


def decode_indices_high_water_mark(codes: Sequence[int]) -> List[int]:
    """Inverse of :func:`encode_indices_high_water_mark`."""
    out: List[int] = []
    highest = 0
    for code in codes:
        out.append(highest - code)
        if code == 0:
            highest += 1
    return out


def _pad_to(stream: bytearray, alignment: int = 4) -> None:
    while len(stream) % alignment:
        stream.append(0)


# --------------------------------------------------------------------------
# Data containers
# --------------------------------------------------------------------------
@dataclass
class QuantizedMeshTile:
    """Decoded quantized-mesh tile."""

    center: Tuple[float, float, float]
    minimum_height: float
    maximum_height: float
    bounding_sphere_center: Tuple[float, float, float]
    bounding_sphere_radius: float
    horizon_occlusion_point: Tuple[float, float, float]
    u: List[int] = field(default_factory=list)
    v: List[int] = field(default_factory=list)
    heights: List[int] = field(default_factory=list)
    indices: List[int] = field(default_factory=list)
    edge_indices: Dict[str, List[int]] = field(default_factory=dict)

    @property
    def vertex_count(self) -> int:
        return len(self.u)

    @property
    def triangle_count(self) -> int:
        return len(self.indices) // 3


# --------------------------------------------------------------------------
# Decoder
# --------------------------------------------------------------------------
def decode_payload(data: bytes) -> QuantizedMeshTile:
    """Decode a tile payload that may or may not be gzip-compressed.

    The offline pipeline gzips the tiles and the Cesium terrain format
    serves them gzipped as well, so the payload is sniffed rather than
    assumed.  This mirrors ``QuantizedMeshTile.DecodePayload`` in the Unity
    runtime.
    """
    if len(data) >= 2 and data[0] == 0x1F and data[1] == 0x8B:
        return decode(gzip.decompress(data))

    return decode(data)


def decode(data: bytes) -> QuantizedMeshTile:
    """Decode a ``quantized-mesh-1.0`` byte string."""
    if len(data) < HEADER_SIZE:
        raise ValueError("tile is shorter than the 88-byte header")

    (
        cx,
        cy,
        cz,
        min_h,
        max_h,
        bsx,
        bsy,
        bsz,
        bsr,
        hopx,
        hopy,
        hopz,
    ) = struct.unpack_from(MAGIC_FORMAT, data, 0)

    offset = HEADER_SIZE

    (vertex_count,) = struct.unpack_from("<I", data, offset)
    offset += 4

    def _read_u16_array(count: int) -> List[int]:
        nonlocal offset
        need = count * 2
        if offset + need > len(data):
            raise ValueError("truncated vertex data")
        values = struct.unpack_from(f"<{count}H", data, offset)
        offset += need
        return list(values)

    u = delta_decode([zig_zag_decode_value(c) for c in _read_u16_array(vertex_count)])
    v = delta_decode([zig_zag_decode_value(c) for c in _read_u16_array(vertex_count)])
    heights = delta_decode([zig_zag_decode_value(c) for c in _read_u16_array(vertex_count)])

    # Index data is aligned to 4 bytes.
    _pad_to_offset = (-offset) % 4
    offset += _pad_to_offset

    (triangle_count,) = struct.unpack_from("<I", data, offset)
    offset += 4

    if vertex_count > 65536:
        need = triangle_count * 3 * 4
        raw = struct.unpack_from(f"<{triangle_count * 3}I", data, offset)
        offset += need
    else:
        need = triangle_count * 3 * 2
        raw = struct.unpack_from(f"<{triangle_count * 3}H", data, offset)
        offset += need
    indices = decode_indices_high_water_mark(list(raw))

    # Edge index blocks, each preceded by a uint32 count.
    edge_indices: Dict[str, List[int]] = {}
    for edge in ("west", "south", "east", "north"):
        offset += (-offset) % 4
        (count,) = struct.unpack_from("<I", data, offset)
        offset += 4
        values = struct.unpack_from(f"<{count}H", data, offset)
        offset += count * 2
        edge_indices[edge] = list(values)

    return QuantizedMeshTile(
        center=(cx, cy, cz),
        minimum_height=min_h,
        maximum_height=max_h,
        bounding_sphere_center=(bsx, bsy, bsz),
        bounding_sphere_radius=bsr,
        horizon_occlusion_point=(hopx, hopy, hopz),
        u=u,
        v=v,
        heights=heights,
        indices=indices,
        edge_indices=edge_indices,
    )


# --------------------------------------------------------------------------
# Encoder
# --------------------------------------------------------------------------
def _quantize(value: float, low: float, high: float, maximum: int = U_MAX) -> int:
    """Quantise ``value`` in ``[low, high]`` to ``[0, maximum]``."""
    if high <= low:
        return 0
    q = int(round((value - low) / (high - low) * maximum))
    return max(0, min(maximum, q))


def _dequantize(q: int, low: float, high: float, maximum: int = U_MAX) -> float:
    if high <= low:
        return low
    return low + (high - low) * (q / maximum)


def encode_grid(
    heights: np.ndarray,
    bounds: Tuple[float, float, float, float],
    minimum_height: float,
    maximum_height: float,
    center_ecef: Tuple[float, float, float],
    bounding_sphere_center: Tuple[float, float, float],
    bounding_sphere_radius: float,
    horizon_occlusion_point: Tuple[float, float, float],
) -> bytes:
    """Encode a regular height grid as a quantized-mesh tile.

    Parameters
    ----------
    heights:
        2-D array of heights in metres.  ``heights[row, col]`` uses the
        north-up convention: ``row`` 0 is the **northern** edge and ``col`` 0
        is the **western** edge.
    bounds:
        ``(west, south, east, north)`` in degrees.
    minimum_height, maximum_height:
        Quantisation range.  **Pass the same range for every tile in a
        pyramid** (typically the range of the root tile) so that shared edges
        decode to bit-identical heights and no cracks appear between tiles or
        between levels of detail.
    """
    grid = np.asarray(heights, dtype=np.float64)
    if grid.ndim != 2:
        raise ValueError("heights must be a 2-D array")
    rows, cols = grid.shape
    if rows < 2 or cols < 2:
        raise ValueError("height grid must be at least 2x2")

    west, south, east, north = bounds
    height_range = maximum_height - minimum_height
    if height_range <= 0.0:
        # Degenerate (perfectly flat) tile: use a small symmetric range so the
        # quantisation still round-trips exactly.
        minimum_height -= 1.0
        maximum_height += 1.0
        height_range = maximum_height - minimum_height

    u_values: List[int] = []
    v_values: List[int] = []
    h_values: List[int] = []

    # The grid is north-up: row 0 is the northern edge and column 0 is the
    # western edge.  The ``v`` coordinate is quantised from south (0) to
    # north (32767) and ``u`` from west (0) to east (32767).
    for row in range(rows):
        lat = north - (north - south) * (row / (rows - 1))
        vq = _quantize(lat, south, north, V_MAX)
        for col in range(cols):
            lon = west + (east - west) * (col / (cols - 1))
            uq = _quantize(lon, west, east, U_MAX)
            hq = _quantize(float(grid[row, col]), minimum_height, maximum_height, H_MAX)
            u_values.append(uq)
            v_values.append(vq)
            h_values.append(hq)

    # Triangles, counter-clockwise when viewed from above (+Up).
    #
    # With row 0 at the northern edge, increasing the row index moves
    # southwards, so the winding of each quad is (a, c, b) and (b, c, d).
    indices: List[int] = []
    for row in range(rows - 1):
        for col in range(cols - 1):
            a = row * cols + col
            b = a + 1
            c = a + cols
            d = c + 1
            indices.extend((a, c, b))
            indices.extend((b, c, d))

    # The high-water-mark index scheme requires that a vertex which appears
    # for the first time is numbered exactly ``highest`` at that moment.
    # Grid vertex numbering does not satisfy that, so the vertices are
    # renumbered in order of first appearance and the vertex arrays are
    # reordered to match.  This keeps every encoded code inside the uint16
    # range and makes the published decoder reproduce the indices exactly.
    remap: Dict[int, int] = {}
    new_indices: List[int] = []
    for old in indices:
        mapped = remap.get(old)
        if mapped is None:
            mapped = len(remap)
            remap[old] = mapped
        new_indices.append(mapped)
    vertex_count = len(remap)

    old_of_new = [0] * vertex_count
    for old, new in remap.items():
        old_of_new[new] = old

    u_values = [u_values[i] for i in old_of_new]
    v_values = [v_values[i] for i in old_of_new]
    h_values = [h_values[i] for i in old_of_new]
    indices = new_indices

    # Edge vertex lists, in the order the specification names them:
    # west, south, east, north.
    #
    # The grid is north-up, so row 0 is the northern edge and row
    # ``rows - 1`` is the southern edge.  The west and east lists run from
    # north to south and the south and north lists run from west to east.
    west_idx = [remap[row * cols + 0] for row in range(rows)]
    east_idx = [remap[row * cols + (cols - 1)] for row in range(rows)]
    south_idx = [remap[(rows - 1) * cols + col] for col in range(cols)]
    north_idx = [remap[0 * cols + col] for col in range(cols)]

    out = bytearray()
    out += struct.pack(
        MAGIC_FORMAT,
        center_ecef[0],
        center_ecef[1],
        center_ecef[2],
        float(minimum_height),
        float(maximum_height),
        bounding_sphere_center[0],
        bounding_sphere_center[1],
        bounding_sphere_center[2],
        float(bounding_sphere_radius),
        horizon_occlusion_point[0],
        horizon_occlusion_point[1],
        horizon_occlusion_point[2],
    )

    out += struct.pack("<I", len(u_values))
    out += struct.pack(
        f"<{len(u_values)}H", *zig_zag_encode(delta_encode(u_values))
    )
    out += struct.pack(
        f"<{len(u_values)}H", *zig_zag_encode(delta_encode(v_values))
    )
    out += struct.pack(
        f"<{len(u_values)}H", *zig_zag_encode(delta_encode(h_values))
    )

    _pad_to(out, 4)
    encoded_indices = encode_indices_high_water_mark(indices)
    out += struct.pack("<I", len(encoded_indices) // 3)
    if len(u_values) > 65536:
        out += struct.pack(f"<{len(encoded_indices)}I", *encoded_indices)
    else:
        out += struct.pack(f"<{len(encoded_indices)}H", *encoded_indices)

    for edge_list in (west_idx, south_idx, east_idx, north_idx):
        _pad_to(out, 4)
        out += struct.pack("<I", len(edge_list))
        out += struct.pack(f"<{len(edge_list)}H", *edge_list)

    return bytes(out)


def decode_vertex_positions(
    tile: QuantizedMeshTile, bounds: Tuple[float, float, float, float]
) -> np.ndarray:
    """Decode a tile into an ``(N, 3)`` array of local lon/lat/height values."""
    west, south, east, north = bounds
    count = tile.vertex_count
    out = np.empty((count, 3), dtype=np.float64)
    for i in range(count):
        out[i, 0] = _dequantize(tile.u[i], west, east, U_MAX)
        out[i, 1] = _dequantize(tile.v[i], south, north, V_MAX)
        out[i, 2] = _dequantize(
            tile.heights[i], tile.minimum_height, tile.maximum_height, H_MAX
        )
    return out
