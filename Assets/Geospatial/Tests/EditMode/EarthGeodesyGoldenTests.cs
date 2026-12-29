// EARTH - cross-language geodesy tests.
//
// The offline Python pipeline is the reference implementation of the EARTH
// geodesy algorithms.  This suite loads the golden vectors that
// Tools/generate_golden_vectors.py produces and asserts that the C# results
// match them, so the two implementations can never drift apart silently.

using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using NUnit.Framework;
using UnityEngine;
using EARTH.Geospatial;

namespace EARTH.Geospatial.Tests
{
    public class EarthGeodesyGoldenTests
    {
        private static GoldenVectors _vectors;

        [Serializable]
        private class Tolerances
        {
            // Unity's JsonUtility cannot populate a Dictionary, and a
            // JSON object cannot populate a double[] field, so model
            // the tolerance object explicitly.  Field names must match
            // the keys written by Tools/generate_golden_vectors.py.
            public double ecef_metres;
            public double angle_degrees;
            public double distance_metres;
            public double illuminated_fraction;
            public double position_metres;
        }

        [Serializable]
        private class GoldenVectors
        {
            public Tolerances tolerances;
            public LocationVector[] locations;
            public DistanceVector[] distances;
            public BearingVector[] bearings;
            public DestinationVector[] destinations;
            public SolarVector[] solar;
            public LunarVector[] lunar;
            public TilingVector[] tiling;
        }

        [Serializable]
        private class LocationVector
        {
            public string name;
            public double latitude;
            public double longitude;
            public double height;
            public double[] ecef;
            public double[] ecef_round_trip;
            public double[] enu_offset;
            public double[] enu_ecef;
            public double[] enu_round_trip;
        }

        [Serializable]
        private class DistanceVector
        {
            public string from;
            public string to;
            public double metres;
        }

        [Serializable]
        private class BearingVector
        {
            public string from;
            public string to;
            public double degrees;
        }

        [Serializable]
        private class DestinationVector
        {
            public string from;
            public double bearing_degrees;
            public double distance_metres;
            public double latitude;
            public double longitude;
        }

        [Serializable]
        private class SolarVector
        {
            public string label;
            public string location;
            public double altitude_degrees;
            public double azimuth_degrees;
            public double declination_degrees;
            public double hour_angle_degrees;
            public double equation_of_time_minutes;
            public bool is_up;
        }

        [Serializable]
        private class LunarVector
        {
            public string label;
            public string location;
            public double altitude_degrees;
            public double azimuth_degrees;
            public double illuminated_fraction;
            public string phase_name;
        }

        [Serializable]
        private class TilingVector
        {
            public int level;
            public int x;
            public int y;
            public double west;
            public double south;
            public double east;
            public double north;
            public string label;
        }

        private static GoldenVectors Load()
        {
            if (_vectors != null)
            {
                return _vectors;
            }

            string path = Path.Combine(Application.dataPath, "Geospatial", "Tests",
                                        "EditMode", "GeospatialGoldenVectors.json");
            Assert.IsTrue(File.Exists(path), $"the golden vector file is missing: {path}");

            _vectors = JsonUtility.FromJson<GoldenVectors>(File.ReadAllText(path));
            Assert.IsNotNull(_vectors, "the golden vector file could not be parsed");
            return _vectors;
        }

        private static Dictionary<string, LocationVector> LocationMap()
        {
            var map = new Dictionary<string, LocationVector>();
            foreach (LocationVector entry in Load().locations)
            {
                map[entry.name] = entry;
            }

            return map;
        }

        // ------------------------------------------------------------------
        // Geodetic conversions
        // ------------------------------------------------------------------
        [Test]
        public void GeodeticToEcefMatchesTheReference()
        {
            double tolerance = Load().tolerances.ecef_metres;

            foreach (LocationVector entry in Load().locations)
            {
                Vector3Double ecef = EarthGeodetic.GeodeticToEcef(entry.latitude,
                                                                 entry.longitude,
                                                                 entry.height);
                Assert.AreEqual(entry.ecef[0], ecef.X, tolerance, entry.name + " x");
                Assert.AreEqual(entry.ecef[1], ecef.Y, tolerance, entry.name + " y");
                Assert.AreEqual(entry.ecef[2], ecef.Z, tolerance, entry.name + " z");
            }
        }

        [Test]
        public void EcefToGeodeticRoundTrips()
        {
            double tolerance = Load().tolerances.ecef_metres;

            foreach (LocationVector entry in Load().locations)
            {
                GeodeticPosition position = EarthGeodetic.EcefToGeodetic(entry.ecef[0],
                                                                        entry.ecef[1],
                                                                        entry.ecef[2]);
                Assert.AreEqual(entry.latitude, position.Latitude, tolerance,
                                entry.name + " latitude");
                Assert.AreEqual(entry.longitude, position.Longitude, tolerance,
                                entry.name + " longitude");
                Assert.AreEqual(entry.height, position.Height, tolerance * 100.0,
                                entry.name + " height");
            }
        }

        [Test]
        public void LocalTangentFrameRoundTrips()
        {
            double tolerance = Load().tolerances.ecef_metres;

            foreach (LocationVector entry in Load().locations)
            {
                var frame = new EarthGeodetic.LocalTangentFrame(entry.latitude,
                                                                entry.longitude,
                                                                entry.height);

                Vector3Double local = frame.EcefToLocal(entry.enu_ecef[0],
                                                        entry.enu_ecef[1],
                                                        entry.enu_ecef[2]);
                Assert.AreEqual(entry.enu_offset[0], local.X, tolerance, entry.name + " east");
                Assert.AreEqual(entry.enu_offset[1], local.Y, tolerance, entry.name + " north");
                Assert.AreEqual(entry.enu_offset[2], local.Z, tolerance, entry.name + " up");
            }
        }

        [Test]
        public void LocalToEcefMatchesTheReference()
        {
            double tolerance = Load().tolerances.ecef_metres;

            foreach (LocationVector entry in Load().locations)
            {
                var frame = new EarthGeodetic.LocalTangentFrame(entry.latitude,
                                                                entry.longitude,
                                                                entry.height);
                Vector3Double ecef = frame.LocalToEcef(entry.enu_offset[0],
                                                        entry.enu_offset[1],
                                                        entry.enu_offset[2]);
                Assert.AreEqual(entry.enu_ecef[0], ecef.X, tolerance, entry.name + " x");
                Assert.AreEqual(entry.enu_ecef[1], ecef.Y, tolerance, entry.name + " y");
                Assert.AreEqual(entry.enu_ecef[2], ecef.Z, tolerance, entry.name + " z");
            }
        }

        // ------------------------------------------------------------------
        // Distance, bearing and destination
        // ------------------------------------------------------------------
        [Test]
        public void HaversineDistanceMatchesTheReference()
        {
            double tolerance = Load().tolerances.distance_metres;
            Dictionary<string, LocationVector> map = LocationMap();

            foreach (DistanceVector entry in Load().distances)
            {
                LocationVector a = map[entry.from];
                LocationVector b = map[entry.to];

                double distance = EarthGeodetic.HaversineDistance(a.latitude, a.longitude,
                                                                 b.latitude, b.longitude);
                Assert.AreEqual(entry.metres, distance, tolerance,
                                $"{entry.from} -> {entry.to}");
            }
        }

        [Test]
        public void InitialBearingMatchesTheReference()
        {
            double tolerance = Load().tolerances.angle_degrees;
            Dictionary<string, LocationVector> map = LocationMap();

            foreach (BearingVector entry in Load().bearings)
            {
                LocationVector a = map[entry.from];
                LocationVector b = map[entry.to];

                double bearing = EarthGeodetic.InitialBearing(a.latitude, a.longitude,
                                                              b.latitude, b.longitude);
                Assert.AreEqual(entry.degrees, bearing, tolerance,
                                $"{entry.from} -> {entry.to}");
            }
        }

        [Test]
        public void DestinationPointMatchesTheReference()
        {
            double tolerance = Load().tolerances.angle_degrees;
            Dictionary<string, LocationVector> map = LocationMap();

            foreach (DestinationVector entry in Load().destinations)
            {
                LocationVector a = map[entry.from];

                GeodeticPosition destination = EarthGeodetic.DestinationPoint(
                    a.latitude, a.longitude, entry.bearing_degrees, entry.distance_metres);

                Assert.AreEqual(entry.latitude, destination.Latitude, tolerance,
                                $"{entry.from} {entry.bearing_degrees}");
                Assert.AreEqual(entry.longitude, destination.Longitude, tolerance,
                                $"{entry.from} {entry.bearing_degrees}");
            }
        }

        // ------------------------------------------------------------------
        // Solar and lunar positions
        // ------------------------------------------------------------------
        [Test]
        public void SolarPositionMatchesTheReference()
        {
            double tolerance = Load().tolerances.angle_degrees;
            Dictionary<string, LocationVector> map = LocationMap();

            foreach (SolarVector entry in Load().solar)
            {
                LocationVector location = map[entry.location];
                double julian = JulianDayFor(entry.label, location);

                SolarPosition solar = EarthGeodetic.SolarPosition(julian, location.latitude,
                                                                  location.longitude);

                Assert.AreEqual(entry.altitude_degrees, solar.AltitudeDegrees, tolerance,
                                $"{entry.label} {entry.location} altitude");
                Assert.AreEqual(entry.azimuth_degrees, solar.AzimuthDegrees, tolerance,
                                $"{entry.label} {entry.location} azimuth");
                Assert.AreEqual(entry.declination_degrees, solar.DeclinationDegrees, tolerance,
                                $"{entry.label} {entry.location} declination");
                Assert.AreEqual(entry.hour_angle_degrees, solar.HourAngleDegrees, tolerance,
                                $"{entry.label} {entry.location} hour angle");
                Assert.AreEqual(entry.equation_of_time_minutes,
                                solar.EquationOfTimeMinutes, tolerance,
                                $"{entry.label} {entry.location} equation of time");
                Assert.AreEqual(entry.is_up, solar.IsUp,
                                $"{entry.label} {entry.location} is up");
            }
        }

        [Test]
        public void LunarPositionMatchesTheReference()
        {
            double tolerance = Load().tolerances.angle_degrees;
            Dictionary<string, LocationVector> map = LocationMap();

            foreach (LunarVector entry in Load().lunar)
            {
                LocationVector location = map[entry.location];
                double julian = JulianDayTerrestrialFor(entry.label, location);

                LunarPosition lunar = EarthGeodetic.LunarPosition(julian, location.latitude,
                                                                  location.longitude);

                Assert.AreEqual(entry.altitude_degrees, lunar.AltitudeDegrees, tolerance,
                                $"{entry.label} {entry.location} altitude");
                Assert.AreEqual(entry.azimuth_degrees, lunar.AzimuthDegrees, tolerance,
                                $"{entry.label} {entry.location} azimuth");
                Assert.AreEqual(entry.illuminated_fraction, lunar.IlluminatedFraction,
                                Load().tolerances.illuminated_fraction,
                                $"{entry.label} {entry.location} illuminated fraction");
                Assert.AreEqual(entry.phase_name, lunar.PhaseName,
                                $"{entry.label} {entry.location} phase");
            }
        }

        [Test]
        public void MeeusWorkedExampleIsReproduced()
        {
            // Meeus, Astronomical Algorithms 2nd ed., example 47.a:
            // 1992 April 12.0 TD gives lambda = 133.162655 degrees,
            // beta = -3.229126 degrees and Delta = 368409.7 km.
            EarthGeodetic.MoonEclipticalPosition(2448724.5, out double longitude,
                                                 out double latitude, out double distance);

            Assert.AreEqual(133.162655, longitude, 1e-6);
            Assert.AreEqual(-3.229126, latitude, 1e-6);
            Assert.AreEqual(368409.7, distance, 0.05);
        }

        [Test]
        public void DeltaTIsCloseToTheObservedValues()
        {
            Assert.AreEqual(73.7, EarthGeodetic.DeltaTSeconds(2023, 10.0), 1.0);
            Assert.AreEqual(74.1, EarthGeodetic.DeltaTSeconds(2024, 6.0), 1.0);
            Assert.AreEqual(63.9, EarthGeodetic.DeltaTSeconds(2000, 1.0), 1.0);
        }

        // ------------------------------------------------------------------
        // Tiling
        // ------------------------------------------------------------------
        [Test]
        public void TileRectanglesMatchTheReference()
        {
            double tolerance = 1e-9;

            foreach (TilingVector entry in Load().tiling)
            {
                if (string.IsNullOrEmpty(entry.label))
                {
                    var tile = new EarthTileId(entry.level, entry.x, entry.y);
                    EarthRectangle rectangle = EarthTilingScheme.Rectangle(tile);

                    Assert.AreEqual(entry.west, rectangle.West, tolerance, tile.ToString());
                    Assert.AreEqual(entry.south, rectangle.South, tolerance, tile.ToString());
                    Assert.AreEqual(entry.east, rectangle.East, tolerance, tile.ToString());
                    Assert.AreEqual(entry.north, rectangle.North, tolerance, tile.ToString());
                }
            }
        }

        [Test]
        public void TileForPointMatchesTheReference()
        {
            foreach (TilingVector entry in Load().tiling)
            {
                if (string.IsNullOrEmpty(entry.label) ||
                    !entry.label.StartsWith("point:", StringComparison.Ordinal))
                {
                    continue;
                }

                string[] parts = entry.label.Split(':');
                LocationVector location = LocationMap()[parts[1]];

                EarthTileId tile = EarthTilingScheme.TileForPoint(location.latitude,
                                                                  location.longitude,
                                                                  entry.level);
                Assert.AreEqual(entry.x, tile.X, entry.label);
                Assert.AreEqual(entry.y, tile.Y, entry.label);
            }
        }

        [Test]
        public void TilingSchemeCountsAreCesiumCompatible()
        {
            Assert.AreEqual(2, EarthTilingScheme.NumberOfXTilesAtLevel(0));
            Assert.AreEqual(1, EarthTilingScheme.NumberOfYTilesAtLevel(0));
            Assert.AreEqual(4, EarthTilingScheme.NumberOfXTilesAtLevel(1));
            Assert.AreEqual(2, EarthTilingScheme.NumberOfYTilesAtLevel(1));
            Assert.AreEqual(1024, EarthTilingScheme.NumberOfXTilesAtLevel(9));
            Assert.AreEqual(512, EarthTilingScheme.NumberOfYTilesAtLevel(9));
        }

        [Test]
        public void LongitudeWrappingIsCorrect()
        {
            // Wrapping targets the half-open interval [-180, 180), as in
            // the Python reference: 181 degrees is -179, and -181 is +179.
            Assert.AreEqual(-179.0, EarthGeodetic.WrapLongitude(181.0), 1e-9);
            Assert.AreEqual(179.0, EarthGeodetic.WrapLongitude(-181.0), 1e-9);
            Assert.AreEqual(0.0, EarthGeodetic.WrapLongitude(360.0), 1e-9);
            Assert.AreEqual(-90.0, EarthGeodetic.WrapLongitude(270.0), 1e-9);
        }

        // ------------------------------------------------------------------
        // Helpers
        // ------------------------------------------------------------------
        private static readonly Dictionary<string, DateTime> Instants =
            new Dictionary<string, DateTime>
            {
                { "OctoberNewMoon", new DateTime(2023, 10, 14, 6, 0, 0, DateTimeKind.Utc) },
                { "NovemberFullMoon", new DateTime(2023, 11, 18, 9, 0, 0, DateTimeKind.Utc) },
                { "DecemberSolstice", new DateTime(2023, 12, 22, 3, 0, 0, DateTimeKind.Utc) },
                { "MidnightEpoch2024", new DateTime(2024, 1, 1, 12, 0, 0, DateTimeKind.Utc) },
                { "MarchEquinox", new DateTime(2024, 3, 20, 3, 6, 0, DateTimeKind.Utc) },
                { "JuneSolstice", new DateTime(2024, 6, 21, 20, 51, 0, DateTimeKind.Utc) },
                { "JuneSolsticeNoonUTC", new DateTime(2024, 6, 21, 12, 0, 0, DateTimeKind.Utc) }
            };

        /// <summary>
        /// The Julian Day the reference vectors were generated with.  The
        /// Python reference used the UTC Julian Day, so the C# side uses the
        /// same value for an exact comparison.
        /// </summary>
        private static double JulianDayFor(string label, LocationVector location)
        {
            if (!Instants.TryGetValue(label, out DateTime instant))
            {
                Assert.Fail($"unknown instant label '{label}'");
                return 0.0;
            }

            return EarthGeodetic.JulianDayFromDateTime(instant);
        }

        /// <summary>
        /// The lunar series in Meeus chapter 47 is defined in Terrestrial
        /// Time, so the reference vectors were generated with the TT Julian
        /// Day.
        /// </summary>
        private static double JulianDayTerrestrialFor(string label, LocationVector location)
        {
            if (!Instants.TryGetValue(label, out DateTime instant))
            {
                Assert.Fail($"unknown instant label '{label}'");
                return 0.0;
            }

            return EarthGeodetic.JulianDayTerrestrial(instant);
        }
    }
}
