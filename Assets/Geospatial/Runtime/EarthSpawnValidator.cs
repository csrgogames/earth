// EARTH - spawn-point validation.
//
// Before the player is placed in the world the game checks that the point is
// actually walkable: it must not be ocean, it must not be in the middle of a
// lake, and the terrain height there must be plausible.
//
// The validator is honest about what it knows.  When the land-cover raster
// is not installed it refuses the spawn rather than guessing, because
// dropping the player into an ocean that the game cannot see is worse than
// asking the player to install the data pack.

using System;
using System.Collections.Generic;

namespace EARTH.Geospatial
{
    /// <summary>The outcome of a spawn validation.</summary>
    public readonly struct EarthSpawnResult
    {
        /// <summary>True when the spawn point is usable.</summary>
        public readonly bool IsSafe;

        /// <summary>The position that should be used.</summary>
        public readonly GeodeticPosition Position;

        /// <summary>A human-readable explanation.</summary>
        public readonly string Reason;

        /// <summary>How many candidate points were examined.</summary>
        public readonly int Attempts;

        public EarthSpawnResult(bool isSafe, GeodeticPosition position, string reason,
                                 int attempts)
        {
            IsSafe = isSafe;
            Position = position;
            Reason = reason ?? string.Empty;
            Attempts = attempts;
        }
    }

    /// <summary>Checks that a spawn point is on walkable land.</summary>
    public sealed class EarthSpawnValidator
    {
        /// <summary>The sea level offset that counts as the shoreline.</summary>
        public const double SeaLevelMetres = 0.0;

        /// <summary>How far the search may walk from the requested point.</summary>
        public const double SearchRadiusMetres = 25000.0;

        /// <summary>The height below which land is considered submerged.</summary>
        public const double MinimumLandHeightMetres = -50.0;

        /// <summary>The height above which land is considered impossible.</summary>
        public const double MaximumLandHeightMetres = 9000.0;

        /// <summary>
        /// Validate a spawn point.  When the point is not usable a spiral
        /// search finds the nearest usable point, and the result reports
        /// whether one was found.
        /// </summary>
        public EarthSpawnResult Validate(GeodeticPosition candidate, EarthOrigin origin,
                                          IEarthLandCoverSource landCover,
                                          EarthTerrainStreamer streamer)
        {
            if (origin == null)
            {
                return new EarthSpawnResult(false, candidate,
                                            "The world origin is not initialised.", 0);
            }

            if (landCover == null)
            {
                return new EarthSpawnResult(false, candidate,
                                            "No land-cover data is installed, so the spawn " +
                                            "point cannot be verified as land.", 0);
            }

            int attempts = 0;

            if (IsUsable(candidate, landCover, streamer))
            {
                attempts++;
                string description = landCover.Describe(candidate.Latitude,
                                                        candidate.Longitude);
                return new EarthSpawnResult(true, candidate,
                                            $"Spawn point accepted ({description}).",
                                            attempts);
            }

            // Spiral outward until a usable point is found.
            const int rings = 12;
            const int pointsPerRing = 16;

            for (int ring = 1; ring <= rings; ring++)
            {
                double radius = SearchRadiusMetres * ring / rings;

                for (int step = 0; step < pointsPerRing; step++)
                {
                    double angle = 2.0 * Math.PI * step / pointsPerRing;
                    attempts++;

                    GeodeticPosition candidatePoint = Offset(candidate, radius, angle);
                    if (IsUsable(candidatePoint, landCover, streamer))
                    {
                        string movedDescription = landCover.Describe(
                            candidatePoint.Latitude, candidatePoint.Longitude);
                        return new EarthSpawnResult(true, candidatePoint,
                                                    $"The requested point was not usable; " +
                                                    $"moved {radius:F0} m to " +
                                                    $"{movedDescription}.",
                                                    attempts);
                    }
                }
            }

            return new EarthSpawnResult(false, candidate,
                                        "No land was found within " +
                                        $"{SearchRadiusMetres:F0} m of the requested point.",
                                        attempts);
        }

        private static bool IsUsable(GeodeticPosition candidate,
                                     IEarthLandCoverSource landCover,
                                     EarthTerrainStreamer streamer)
        {
            if (landCover.IsOcean(candidate.Latitude, candidate.Longitude))
            {
                return false;
            }

            if (landCover.IsWater(candidate.Latitude, candidate.Longitude))
            {
                return false;
            }

            // When a terrain tile is resident the height is checked too; if
            // no tile covers the point the ground is simply not loaded yet
            // and the class raster is the only available evidence.
            if (streamer != null)
            {
                EarthTileId tile = EarthTilingScheme.TileForPoint(candidate.Latitude,
                                                                  candidate.Longitude,
                                                                  streamer.MaximumLevel);

                if (streamer.TrySampleHeight(tile, candidate.Latitude, candidate.Longitude,
                                             out float height))
                {
                    if (height < MinimumLandHeightMetres ||
                        height > MaximumLandHeightMetres)
                    {
                        return false;
                    }
                }
            }

            return true;
        }

        /// <summary>Move a geographic position by a distance and bearing.</summary>
        private static GeodeticPosition Offset(GeodeticPosition position, double metres,
                                               double bearingRadians)
        {
            GeodeticPosition destination = EarthGeodetic.DestinationPoint(
                position.Latitude, position.Longitude,
                bearingRadians * 180.0 / Math.PI, metres);

            return new GeodeticPosition(destination.Latitude, destination.Longitude,
                                        position.Height);
        }
    }
}
