// EARTH - geodetic quadtree tiling scheme.
//
// Runtime mirror of DataPipeline/earthpy/tiling.py.  The scheme is Cesium's
// GeographicTilingScheme so that tiles produced by the offline pipeline can be
// served by any Cesium terrain endpoint and consumed here unchanged.
//
// Level 0 contains 2 tiles (the two hemispheres).  Level z contains
// 2^(z+1) columns by 2^z rows.  x increases eastwards, y increases
// northwards (TMS convention).

using System;

namespace EARTH.Geospatial
{
    /// <summary>Address of a tile in the geodetic quadtree.</summary>
    [Serializable]
    public struct EarthTileId : IEquatable<EarthTileId>
    {
        public int Level;
        public int X;
        public int Y;

        public EarthTileId(int level, int x, int y)
        {
            Level = level;
            X = x;
            Y = y;
        }

        public static readonly EarthTileId Invalid = new EarthTileId(-1, -1, -1);

        public bool IsValid => Level >= 0;

        public EarthTileId Parent
        {
            get
            {
                if (Level == 0)
                {
                    throw new InvalidOperationException("Level 0 tiles have no parent.");
                }

                return new EarthTileId(Level - 1, X >> 1, Y >> 1);
            }
        }

        /// <summary>Stable string key used for cache keys and deterministic hashing.</summary>
        public string Key => $"{Level}_{X}_{Y}";

        public override string ToString() => $"{Level}/{X}/{Y}";

        public bool Equals(EarthTileId other)
        {
            return Level == other.Level && X == other.X && Y == other.Y;
        }

        public override bool Equals(object obj) => obj is EarthTileId other && Equals(other);

        public override int GetHashCode()
        {
            unchecked
            {
                int hash = 17;
                hash = hash * 31 + Level;
                hash = hash * 31 + X;
                hash = hash * 31 + Y;
                return hash;
            }
        }

        /// <summary>
        /// A stable 32-bit seed derived from the tile address.  Used to seed
        /// deterministic vegetation placement so a tile always regenerates
        /// identically for a given data version.
        /// </summary>
        public uint HashSeed
        {
            get
            {
                unchecked
                {
                    uint hash = 2166136261u;
                    hash = (hash ^ (uint)Level) * 16777619u;
                    hash = (hash ^ (uint)X) * 16777619u;
                    hash = (hash ^ (uint)Y) * 16777619u;
                    return hash;
                }
            }
        }
    }

    /// <summary>Geographic bounds in degrees: west, south, east, north.</summary>
    public readonly struct EarthRectangle
    {
        public readonly double West;
        public readonly double South;
        public readonly double East;
        public readonly double North;

        public EarthRectangle(double west, double south, double east, double north)
        {
            West = west;
            South = south;
            East = east;
            North = north;
        }

        public double CenterLatitude => (South + North) * 0.5;
        public double CenterLongitude => (East + West) * 0.5;

        public bool Contains(double lat, double lon)
        {
            return lat >= South && lat <= North && lon >= West && lon <= East;
        }

        public override string ToString() =>
            $"[{West:F6}, {South:F6}, {East:F6}, {North:F6}]";
    }

    /// <summary>Cesium-compatible geographic (EPSG:4326) quadtree.</summary>
    public static class EarthTilingScheme
    {
        public const string Name = "Geographic";
        public const string Projection = "EPSG:4326";

        public static int NumberOfXTilesAtLevel(int level) => 2 << level;

        public static int NumberOfYTilesAtLevel(int level) => 1 << level;

        public static int TileCountAtLevel(int level) =>
            NumberOfXTilesAtLevel(level) * NumberOfYTilesAtLevel(level);

        /// <summary>Geographic bounds of a tile.</summary>
        public static EarthRectangle Rectangle(EarthTileId tile)
        {
            if (tile.Level < 0)
            {
                throw new ArgumentOutOfRangeException(nameof(tile), "Level must be >= 0.");
            }

            int nx = NumberOfXTilesAtLevel(tile.Level);
            int ny = NumberOfYTilesAtLevel(tile.Level);
            double width = 360.0 / nx;
            double height = 180.0 / ny;
            double west = -180.0 + tile.X * width;
            double south = -90.0 + tile.Y * height;

            return new EarthRectangle(west, south, west + width, south + height);
        }

        /// <summary>Tile containing a geographic point at a given level.</summary>
        public static EarthTileId TileForPoint(double lat, double lon, int level)
        {
            int nx = NumberOfXTilesAtLevel(level);
            int ny = NumberOfYTilesAtLevel(level);
            double wrappedLon = EarthGeodetic.WrapLongitude(lon);

            int x = (int)Math.Floor((wrappedLon + 180.0) / 360.0 * nx);
            int y = (int)Math.Floor((lat + 90.0) / 180.0 * ny);

            x = Math.Max(0, Math.Min(nx - 1, x));
            y = Math.Max(0, Math.Min(ny - 1, y));

            return new EarthTileId(level, x, y);
        }

        /// <summary>The four children of a tile, in (dx, dy) order.</summary>
        public static void Children(EarthTileId tile, EarthTileId[] results)
        {
            if (results == null || results.Length < 4)
            {
                throw new ArgumentException("results must hold 4 tiles.", nameof(results));
            }

            int index = 0;
            for (int dx = 0; dx <= 1; dx++)
            {
                for (int dy = 0; dy <= 1; dy++)
                {
                    results[index++] = new EarthTileId(tile.Level + 1, tile.X * 2 + dx,
                                                      tile.Y * 2 + dy);
                }
            }
        }

        /// <summary>True when <paramref name="ancestor"/> strictly contains a tile.</summary>
        public static bool IsAncestorOf(EarthTileId ancestor, EarthTileId tile)
        {
            if (ancestor.Level >= tile.Level)
            {
                return false;
            }

            int scale = 1 << (tile.Level - ancestor.Level);
            return tile.X / scale == ancestor.X && tile.Y / scale == ancestor.Y;
        }

        /// <summary>Metres per degree of longitude at the given latitude.</summary>
        public static double MetresPerDegreeLongitude(double latitude) =>
            111320.0 * Math.Max(Math.Abs(Math.Cos(latitude * Math.PI / 180.0)), 1e-6);

        /// <summary>Metres per degree of latitude (mean).</summary>
        public const double MetresPerDegreeLatitude = 110574.0;
    }
}
