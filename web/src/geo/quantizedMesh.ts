// EARTH - quantized-mesh-1.0 terrain tile decoder (TypeScript port).
//
// Runtime mirror of Assets/Geospatial/Runtime/QuantizedMeshTile.cs and of the
// Python encoder in DataPipeline/earthpy/quantized_mesh.py. Layout:
//
//   Header, 88 bytes, little-endian
//     double  centerX, centerY, centerZ          ECEF metres
//     float   minimumHeight, maximumHeight        metres above the ellipsoid
//     double  boundingSphereCenterX/Y/Z           ECEF metres
//     double  boundingSphereRadius                metres
//     double  horizonOcclusionPointX/Y/Z
//   Vertex data
//     uint32  vertexCount
//     uint16  u[vertexCount]       east  within the tile, zig-zag delta coded
//     uint16  v[vertexCount]       north within the tile, zig-zag delta coded
//     uint16  height[vertexCount]  metres, zig-zag delta coded
//   Index data (4-byte aligned)
//     uint32  triangleCount
//     uint16  indices[triangleCount*3]  high-water-mark coded
//     (uint32 indices[] when vertexCount > 65536)
//   Edge indices: uint32 count + uint16[] for west, south, east, north.
//
// The shipped .terrain payloads are gzip-compressed; decodePayload sniffs
// the magic number, exactly like the C# DecodePayload.

export const HEADER_SIZE = 88;
export const MAX_QUANTIZED_VALUE = 32767;

export interface QuantizedMeshTileData {
  center: [number, number, number];
  minimumHeight: number;
  maximumHeight: number;
  boundingSphereCenter: [number, number, number];
  boundingSphereRadius: number;
  horizonOcclusionPoint: [number, number, number];
  u: Uint16Array;
  v: Uint16Array;
  height: Uint16Array;
  indices: Uint32Array;
  westEdge: Uint16Array;
  southEdge: Uint16Array;
  eastEdge: Uint16Array;
  northEdge: Uint16Array;
}

class Reader {
  private view: DataView;
  offset = 0;

  constructor(bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  private need(count: number): void {
    if (this.offset + count > this.view.byteLength) {
      throw new Error(
        `Quantized-mesh payload truncated: need ${count} bytes at offset ${this.offset}, ` +
          `only ${this.view.byteLength - this.offset} remain.`,
      );
    }
  }

  f64(): number {
    this.need(8);
    const v = this.view.getFloat64(this.offset, true);
    this.offset += 8;
    return v;
  }

  f32(): number {
    this.need(4);
    const v = this.view.getFloat32(this.offset, true);
    this.offset += 4;
    return v;
  }

  u32(): number {
    this.need(4);
    const v = this.view.getUint32(this.offset, true);
    this.offset += 4;
    return v;
  }

  u16(): number {
    this.need(2);
    const v = this.view.getUint16(this.offset, true);
    this.offset += 2;
    return v;
  }

  align4(): void {
    this.offset = (this.offset + 3) & ~3;
  }
}

/** Decode a zig-zag delta coded coordinate array. */
export function readQuantizedArray(reader: Reader, count: number): Uint16Array {
  const result = new Uint16Array(count);
  let accumulator = 0;
  for (let i = 0; i < count; i++) {
    const code = reader.u16();
    accumulator += (code >> 1) ^ -(code & 1);
    result[i] = accumulator;
  }
  return result;
}

/** Decode the high-water-mark index encoding. */
export function decodeHighWaterMark(codes: Uint16Array): Uint32Array {
  const result = new Uint32Array(codes.length);
  let highest = 0;
  for (let i = 0; i < codes.length; i++) {
    const code = codes[i] as number;
    result[i] = highest - code;
    if (code === 0) {
      highest++;
    }
  }
  return result;
}

function readEdgeArray(reader: Reader): Uint16Array {
  reader.align4();
  const count = reader.u32();
  const result = new Uint16Array(count);
  for (let i = 0; i < count; i++) {
    result[i] = reader.u16();
  }
  return result;
}

/** Decode a raw (already decompressed) tile payload. */
export function decodeQuantizedMesh(bytes: Uint8Array): QuantizedMeshTileData {
  if (bytes.length < HEADER_SIZE) {
    throw new Error(
      `Quantized mesh payload is ${bytes.length} bytes, shorter than the ${HEADER_SIZE}-byte header.`,
    );
  }

  const reader = new Reader(bytes);

  const centerX = reader.f64();
  const centerY = reader.f64();
  const centerZ = reader.f64();
  const minimumHeight = reader.f32();
  const maximumHeight = reader.f32();
  const bsx = reader.f64();
  const bsy = reader.f64();
  const bsz = reader.f64();
  const bsr = reader.f64();
  const hopx = reader.f64();
  const hopy = reader.f64();
  const hopz = reader.f64();

  const vertexCount = reader.u32();
  const u = readQuantizedArray(reader, vertexCount);
  const v = readQuantizedArray(reader, vertexCount);
  const height = readQuantizedArray(reader, vertexCount);

  // Index data is aligned to a 4-byte boundary.
  reader.align4();
  const triangleCount = reader.u32();
  let indices: Uint32Array;
  if (vertexCount > 65536) {
    indices = new Uint32Array(triangleCount * 3);
    for (let i = 0; i < indices.length; i++) {
      indices[i] = reader.u32();
    }
  } else {
    const raw = new Uint16Array(triangleCount * 3);
    for (let i = 0; i < raw.length; i++) {
      raw[i] = reader.u16();
    }
    indices = decodeHighWaterMark(raw);
  }

  const westEdge = readEdgeArray(reader);
  const southEdge = readEdgeArray(reader);
  const eastEdge = readEdgeArray(reader);
  const northEdge = readEdgeArray(reader);

  return {
    center: [centerX, centerY, centerZ],
    minimumHeight,
    maximumHeight,
    boundingSphereCenter: [bsx, bsy, bsz],
    boundingSphereRadius: bsr,
    horizonOcclusionPoint: [hopx, hopy, hopz],
    u,
    v,
    height,
    indices,
    westEdge,
    southEdge,
    eastEdge,
    northEdge,
  };
}

/** De-quantise a height value into metres. */
export function dequantizeHeight(tile: QuantizedMeshTileData, quantized: number): number {
  return (
    tile.minimumHeight +
    ((tile.maximumHeight - tile.minimumHeight) * quantized) / MAX_QUANTIZED_VALUE
  );
}

/**
 * Decode a tile payload that may be gzip-compressed on the wire. Uses the
 * web-standard DecompressionStream (Chromium, Firefox, Safari 17+; also
 * available in Node for the unit tests).
 */
export async function decodeQuantizedMeshPayload(
  bytes: Uint8Array,
): Promise<QuantizedMeshTileData> {
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    if (typeof DecompressionStream === "undefined") {
      throw new Error(
        "Terrain tile is gzip-compressed but this browser has no DecompressionStream.",
      );
    }
    const stream = new Blob([bytes as BlobPart])
      .stream()
      .pipeThrough(new DecompressionStream("gzip"));
    const decompressed = new Uint8Array(await new Response(stream).arrayBuffer());
    return decodeQuantizedMesh(decompressed);
  }
  return decodeQuantizedMesh(bytes);
}
