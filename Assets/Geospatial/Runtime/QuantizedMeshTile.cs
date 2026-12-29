// EARTH - quantized-mesh-1.0 terrain tile decoder.
//
// Runtime mirror of DataPipeline/earthpy/quantized_mesh.py.  The binary layout
// is the open Cesium "quantized-mesh-1.0" format:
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
//   Edge indices
//     uint32 count + uint16[] for west, south, east and north in that order

using System;
using System.IO;
using System.IO.Compression;
using UnityEngine;

namespace EARTH.Geospatial
{
    /// <summary>A decoded quantized-mesh terrain tile.</summary>
    public sealed class QuantizedMeshTile
    {
        public const int HeaderSize = 88;
        public const int MaxQuantizedValue = 32767;

        public Vector3Double Center { get; private set; }
        public float MinimumHeight { get; private set; }
        public float MaximumHeight { get; private set; }
        public Vector3Double BoundingSphereCenter { get; private set; }
        public double BoundingSphereRadius { get; private set; }
        public Vector3Double HorizonOcclusionPoint { get; private set; }

        /// <summary>Quantised east coordinate within the tile (0..32767).</summary>
        public int[] U { get; private set; }

        /// <summary>Quantised north coordinate within the tile (0..32767).</summary>
        public int[] V { get; private set; }

        /// <summary>Quantised height within the tile range (0..32767).</summary>
        public int[] Height { get; private set; }

        public int[] Indices { get; private set; }
        public int[] WestEdge { get; private set; }
        public int[] SouthEdge { get; private set; }
        public int[] EastEdge { get; private set; }
        public int[] NorthEdge { get; private set; }

        public int VertexCount => U?.Length ?? 0;
        public int TriangleCount => (Indices?.Length ?? 0) / 3;

        /// <summary>Decode a raw (already decompressed) tile payload.</summary>
        public static QuantizedMeshTile Decode(byte[] data)
        {
            if (data == null)
            {
                throw new ArgumentNullException(nameof(data));
            }

            if (data.Length < HeaderSize)
            {
                throw new InvalidDataException(
                    $"Quantized mesh payload is {data.Length} bytes, shorter than the " +
                    $"{HeaderSize}-byte header.");
            }

            int offset = 0;

            double cx = ReadDouble(data, ref offset);
            double cy = ReadDouble(data, ref offset);
            double cz = ReadDouble(data, ref offset);
            float minHeight = ReadSingle(data, ref offset);
            float maxHeight = ReadSingle(data, ref offset);
            double bsx = ReadDouble(data, ref offset);
            double bsy = ReadDouble(data, ref offset);
            double bsz = ReadDouble(data, ref offset);
            double bsr = ReadDouble(data, ref offset);
            double hopx = ReadDouble(data, ref offset);
            double hopy = ReadDouble(data, ref offset);
            double hopz = ReadDouble(data, ref offset);

            uint vertexCount = ReadUInt32(data, ref offset);

            int[] u = ReadQuantizedArray(data, ref offset, (int)vertexCount);
            int[] v = ReadQuantizedArray(data, ref offset, (int)vertexCount);
            int[] height = ReadQuantizedArray(data, ref offset, (int)vertexCount);

            // Index data is aligned to a 4-byte boundary.
            offset += (-offset) & 3;

            uint triangleCount = ReadUInt32(data, ref offset);
            int[] indices;
            if (vertexCount > 65536)
            {
                indices = new int[triangleCount * 3];
                for (int i = 0; i < indices.Length; i++)
                {
                    indices[i] = (int)ReadUInt32(data, ref offset);
                }
            }
            else
            {
                ushort[] raw = new ushort[triangleCount * 3];
                for (int i = 0; i < raw.Length; i++)
                {
                    raw[i] = ReadUInt16(data, ref offset);
                }

                indices = DecodeHighWaterMark(raw);
            }

            int[] west = ReadEdgeArray(data, ref offset);
            int[] south = ReadEdgeArray(data, ref offset);
            int[] east = ReadEdgeArray(data, ref offset);
            int[] north = ReadEdgeArray(data, ref offset);

            return new QuantizedMeshTile
            {
                Center = new Vector3Double(cx, cy, cz),
                MinimumHeight = minHeight,
                MaximumHeight = maxHeight,
                BoundingSphereCenter = new Vector3Double(bsx, bsy, bsz),
                BoundingSphereRadius = bsr,
                HorizonOcclusionPoint = new Vector3Double(hopx, hopy, hopz),
                U = u,
                V = v,
                Height = height,
                Indices = indices,
                WestEdge = west,
                SouthEdge = south,
                EastEdge = east,
                NorthEdge = north
            };
        }

        /// <summary>
        /// Decode a tile payload that may or may not be gzip-compressed.
        ///
        /// The offline pipeline gzips the tiles, and the Cesium terrain
        /// format serves them gzipped as well, so the payload is sniffed
        /// rather than assumed.
        /// </summary>
        public static QuantizedMeshTile DecodePayload(byte[] data)
        {
            if (data == null)
            {
                throw new ArgumentNullException(nameof(data));
            }

            if (data.Length >= 2 && data[0] == 0x1f && data[1] == 0x8b)
            {
                using var source = new MemoryStream(data);
                using var gzip = new GZipStream(source, CompressionMode.Decompress);
                using var memory = new MemoryStream();
                gzip.CopyTo(memory);
                return Decode(memory.ToArray());
            }

            return Decode(data);
        }

        /// <summary>Decode a tile that may be gzip-compressed on the wire.</summary>
        public static QuantizedMeshTile DecodeStream(Stream stream)
        {
            if (stream == null)
            {
                throw new ArgumentNullException(nameof(stream));
            }

            // Peek at the gzip magic number to decide whether to decompress.
            int first = stream.ReadByte();
            int second = stream.ReadByte();

            if (first == -1)
            {
                throw new InvalidDataException("Empty terrain tile stream.");
            }

            if (first == 0x1f && second == 0x8b)
            {
                using var gzip = new GZipStream(stream, CompressionMode.Decompress);
                using var memory = new MemoryStream();
                gzip.CopyTo(memory);
                return Decode(memory.ToArray());
            }

            var buffer = new MemoryStream();
            buffer.WriteByte((byte)first);
            if (second >= 0)
            {
                buffer.WriteByte((byte)second);
            }

            stream.CopyTo(buffer);
            return Decode(buffer.ToArray());
        }

        /// <summary>Decode the high-water-mark index encoding.</summary>
        public static int[] DecodeHighWaterMark(ushort[] codes)
        {
            var result = new int[codes.Length];
            int highest = 0;

            for (int i = 0; i < codes.Length; i++)
            {
                int code = codes[i];
                result[i] = highest - code;
                if (code == 0)
                {
                    highest++;
                }
            }

            return result;
        }

        /// <summary>Decode a zig-zag delta coded coordinate array.</summary>
        public static int[] ReadQuantizedArray(byte[] data, ref int offset, int count)
        {
            var result = new int[count];
            int accumulator = 0;

            for (int i = 0; i < count; i++)
            {
                ushort code = ReadUInt16(data, ref offset);
                accumulator += (code >> 1) ^ -(code & 1);
                result[i] = accumulator;
            }

            return result;
        }

        private static int[] ReadEdgeArray(byte[] data, ref int offset)
        {
            offset += (-offset) & 3;
            uint count = ReadUInt32(data, ref offset);
            var result = new int[count];
            for (int i = 0; i < count; i++)
            {
                result[i] = ReadUInt16(data, ref offset);
            }

            return result;
        }

        /// <summary>De-quantise a height value into metres.</summary>
        public float DequantizeHeight(int quantized)
        {
            return MinimumHeight +
                   (MaximumHeight - MinimumHeight) *
                   (quantized / (float)MaxQuantizedValue);
        }

        /// <summary>Longitude in degrees for a quantised u value.</summary>
        public double LongitudeOf(int vertexIndex, EarthRectangle bounds)
        {
            double t = U[vertexIndex] / (double)MaxQuantizedValue;
            return bounds.West + t * (bounds.East - bounds.West);
        }

        /// <summary>Latitude in degrees for a quantised v value.</summary>
        public double LatitudeOf(int vertexIndex, EarthRectangle bounds)
        {
            double t = V[vertexIndex] / (double)MaxQuantizedValue;
            return bounds.South + t * (bounds.North - bounds.South);
        }

        private static double ReadDouble(byte[] data, ref int offset)
        {
            double value = BitConverter.ToDouble(data, offset);
            offset += 8;
            return value;
        }

        private static float ReadSingle(byte[] data, ref int offset)
        {
            float value = BitConverter.ToSingle(data, offset);
            offset += 4;
            return value;
        }

        private static uint ReadUInt32(byte[] data, ref int offset)
        {
            uint value = BitConverter.ToUInt32(data, offset);
            offset += 4;
            return value;
        }

        private static ushort ReadUInt16(byte[] data, ref int offset)
        {
            ushort value = BitConverter.ToUInt16(data, offset);
            offset += 2;
            return value;
        }
    }
}
