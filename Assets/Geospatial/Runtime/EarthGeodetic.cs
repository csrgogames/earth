// EARTH - WGS84 geodesy primitives.
//
// This file is the runtime mirror of DataPipeline/earthpy/geodesy.py.  The two
// implementations are kept in agreement by the golden-vector tests: the
// Python suite writes expected values into
// Assets/Geospatial/Tests/EditMode/GeospatialGoldenVectors.json and the
// EditMode suite asserts the C# results match them.
//
// Angles are DEGREES at every public API boundary.  Heights are METRES above
// the WGS84 ellipsoid.

using System;

namespace EARTH.Geospatial
{
    /// <summary>
    /// WGS84 geodetic, ECEF and local tangent frame conversions.
    /// </summary>
    public static class EarthGeodetic
    {
        public const double SemiMajorAxis = 6378137.0;
        public const double Flattening = 1.0 / 298.257223563;
        public const double SemiMinorAxis = SemiMajorAxis * (1.0 - Flattening);
        public const double EccentricitySquared = Flattening * (2.0 - Flattening);
        public const double SecondEccentricitySquared =
            EccentricitySquared / (1.0 - EccentricitySquared);
        public const double MeanRadius = 6371008.8;

        private const double DegToRad = Math.PI / 180.0;
        private const double RadToDeg = 180.0 / Math.PI;

        /// <summary>Wrap a longitude into [-180, 180).</summary>
        public static double WrapLongitude(double degrees)
        {
            double lon = Math.IEEERemainder(degrees + 180.0, 360.0);
            if (lon < 0.0)
            {
                lon += 360.0;
            }

            return lon - 180.0;
        }

        /// <summary>Convert WGS84 geodetic coordinates to ECEF metres.</summary>
        public static Vector3Double GeodeticToEcef(double latDeg, double lonDeg, double height)
        {
            double lat = latDeg * DegToRad;
            double lon = lonDeg * DegToRad;
            double sinLat = Math.Sin(lat);
            double cosLat = Math.Cos(lat);

            double n = SemiMajorAxis /
                Math.Sqrt(1.0 - EccentricitySquared * sinLat * sinLat);

            return new Vector3Double(
                (n + height) * cosLat * Math.Cos(lon),
                (n + height) * cosLat * Math.Sin(lon),
                (n * (1.0 - EccentricitySquared) + height) * sinLat);
        }

        /// <summary>Convert ECEF metres to WGS84 geodetic coordinates.</summary>
        public static GeodeticPosition EcefToGeodetic(double x, double y, double z)
        {
            const double a = SemiMajorAxis;
            const double b = SemiMinorAxis;
            const double e2 = EccentricitySquared;
            const double ep2 = SecondEccentricitySquared;

            if (x == 0.0 && y == 0.0)
            {
                double sign = z >= 0.0 ? 1.0 : -1.0;
                return new GeodeticPosition(sign * 90.0, 0.0, Math.Abs(z) - b);
            }

            double r = Math.Sqrt(x * x + y * y);
            double e4 = e2 * e2;

            // Bowring's initial estimate.
            double theta = Math.Atan2(z * a, r * b);
            double sinTheta = Math.Sin(theta);
            double cosTheta = Math.Cos(theta);
            double lat = Math.Atan2(z + ep2 * b * sinTheta * sinTheta * sinTheta,
                                    r - e2 * a * cosTheta * cosTheta * cosTheta);

            // Newton refinement on the geodetic latitude.
            double height = 0.0;
            for (int i = 0; i < 5; i++)
            {
                double sinLat = Math.Sin(lat);
                double n = a / Math.Sqrt(1.0 - e2 * sinLat * sinLat);
                height = r / Math.Cos(lat) - n;
                double latNew = Math.Atan2(z, r * (1.0 - e2 * n / (n + height)));
                if (Math.Abs(latNew - lat) < 1e-15)
                {
                    lat = latNew;
                    break;
                }

                lat = latNew;
            }

            double sinLatFinal = Math.Sin(lat);
            double nFinal = a / Math.Sqrt(1.0 - e2 * sinLatFinal * sinLatFinal);
            height = r / Math.Cos(lat) - nFinal;
            double lon = Math.Atan2(y, x);

            return new GeodeticPosition(lat * RadToDeg, lon * RadToDeg, height);
        }

        /// <summary>
        /// A local topocentric frame anchored to a geodetic origin.
        /// x = East, y = North, z = Up.
        /// </summary>
        public readonly struct LocalTangentFrame
        {
            public readonly double Latitude;
            public readonly double Longitude;
            public readonly double Height;

            public LocalTangentFrame(double latDeg, double lonDeg, double height)
            {
                Latitude = latDeg;
                Longitude = lonDeg;
                Height = height;
            }

            /// <summary>Rows of the ECEF -> ENU rotation matrix.</summary>
            public void GetRotation(out Vector3Double east, out Vector3Double north,
                                     out Vector3Double up)
            {
                double lat = Latitude * DegToRad;
                double lon = Longitude * DegToRad;
                double sinLat = Math.Sin(lat);
                double cosLat = Math.Cos(lat);
                double sinLon = Math.Sin(lon);
                double cosLon = Math.Cos(lon);

                east = new Vector3Double(-sinLon, cosLon, 0.0);
                north = new Vector3Double(-sinLat * cosLon, -sinLat * sinLon, cosLat);
                up = new Vector3Double(cosLat * cosLon, cosLat * sinLon, sinLat);
            }

            public Vector3Double EcefToLocal(double x, double y, double z)
            {
                Vector3Double origin = GeodeticToEcef(Latitude, Longitude, Height);
                double dx = x - origin.X;
                double dy = y - origin.Y;
                double dz = z - origin.Z;

                GetRotation(out Vector3Double east, out Vector3Double north,
                            out Vector3Double up);

                return new Vector3Double(
                    east.X * dx + east.Y * dy + east.Z * dz,
                    north.X * dx + north.Y * dy + north.Z * dz,
                    up.X * dx + up.Y * dy + up.Z * dz);
            }

            public Vector3Double LocalToEcef(double x, double y, double z)
            {
                Vector3Double origin = GeodeticToEcef(Latitude, Longitude, Height);
                GetRotation(out Vector3Double east, out Vector3Double north,
                            out Vector3Double up);

                return new Vector3Double(
                    origin.X + east.X * x + north.X * y + up.X * z,
                    origin.Y + east.Y * x + north.Y * y + up.Y * z,
                    origin.Z + east.Z * x + north.Z * y + up.Z * z);
            }

            public Vector3Double GeodeticToLocal(double latDeg, double lonDeg, double height)
            {
                Vector3Double ecef = GeodeticToEcef(latDeg, lonDeg, height);
                return EcefToLocal(ecef.X, ecef.Y, ecef.Z);
            }

            public GeodeticPosition LocalToGeodetic(double x, double y, double z)
            {
                Vector3Double ecef = LocalToEcef(x, y, z);
                return EcefToGeodetic(ecef.X, ecef.Y, ecef.Z);
            }
        }

        /// <summary>Great-circle distance in metres between two positions.</summary>
        public static double HaversineDistance(double lat1, double lon1, double lat2, double lon2)
        {
            double p1 = lat1 * DegToRad;
            double p2 = lat2 * DegToRad;
            double dLat = (lat2 - lat1) * DegToRad;
            double dLon = (lon2 - lon1) * DegToRad;

            double a = Math.Sin(dLat * 0.5) * Math.Sin(dLat * 0.5) +
                       Math.Cos(p1) * Math.Cos(p2) *
                       Math.Sin(dLon * 0.5) * Math.Sin(dLon * 0.5);
            a = Clamp(a, 0.0, 1.0);

            return 2.0 * MeanRadius * Math.Asin(Math.Sqrt(a));
        }

        /// <summary>Initial great-circle bearing, degrees clockwise from north.</summary>
        public static double InitialBearing(double lat1, double lon1, double lat2, double lon2)
        {
            double p1 = lat1 * DegToRad;
            double p2 = lat2 * DegToRad;
            double dLon = (lon2 - lon1) * DegToRad;

            double y = Math.Sin(dLon) * Math.Cos(p2);
            double x = Math.Cos(p1) * Math.Sin(p2) -
                       Math.Sin(p1) * Math.Cos(p2) * Math.Cos(dLon);

            return Math.Atan2(y, x) * RadToDeg;
        }

        /// <summary>Point reached by travelling a distance along a bearing.</summary>
        public static GeodeticPosition DestinationPoint(double latDeg, double lonDeg,
                                                         double bearingDeg, double distanceM)
        {
            double lat = latDeg * DegToRad;
            double lon = lonDeg * DegToRad;
            double brng = bearingDeg * DegToRad;
            double angular = distanceM / MeanRadius;

            double lat2 = Math.Asin(
                Math.Sin(lat) * Math.Cos(angular) +
                Math.Cos(lat) * Math.Sin(angular) * Math.Cos(brng));

            double lon2 = lon + Math.Atan2(
                Math.Sin(brng) * Math.Sin(angular) * Math.Cos(lat),
                Math.Cos(angular) - Math.Sin(lat) * Math.Sin(lat2));

            return new GeodeticPosition(lat2 * RadToDeg, WrapLongitude(lon2 * RadToDeg), 0.0);
        }

        /// <summary>Julian Day for a UTC calendar date.</summary>
        public static double JulianDay(int year, int month, double day)
        {
            int y = year;
            int m = month;
            if (m <= 2)
            {
                y -= 1;
                m += 12;
            }

            int a = y / 100;
            int b = 2 - a + (a / 4);

            return Math.Floor(365.25 * (y + 4716)) +
                   Math.Floor(30.6001 * (m + 1)) +
                   day + b - 1524.5;
        }

        /// <summary>Julian Day from a UTC DateTime.</summary>
        public static double JulianDayFromDateTime(DateTime utc)
        {
            DateTime t = utc.Kind == DateTimeKind.Utc
                ? utc
                : DateTime.SpecifyKind(utc, DateTimeKind.Utc);

            double fraction = (t.Hour + t.Minute / 60.0 +
                               (t.Second + t.Millisecond / 1000.0) / 3600.0) / 24.0;

            return JulianDay(t.Year, t.Month, t.Day) + fraction;
        }

        /// <summary>Intermediate solar terms shared by the solar and lunar algorithms.</summary>
        public struct SolarTerms
        {
            public double MeanLongitude;
            public double MeanAnomaly;
            public double Eccentricity;
            public double ApparentLongitude;
            public double Obliquity;
            public double EquationOfTime;
        }

        /// <summary>Compute the shared solar terms (NOAA / Meeus).</summary>
        public static SolarTerms ComputeSolarTerms(double julian)
        {
            double t = (julian - 2451545.0) / 36525.0;

            double l0 = (280.46646 + t * (36000.76983 + t * 0.0003032)) % 360.0;
            double m = 357.52911 + t * (35999.05029 - 0.0001537 * t);
            double e = 0.016708634 - t * (0.000042037 + 0.0000001267 * t);

            double c = Math.Sin(m * DegToRad) * (1.914602 - t * (0.004817 + 0.000014 * t)) +
                       Math.Sin(2.0 * m * DegToRad) * (0.019993 - 0.000101 * t) +
                       Math.Sin(3.0 * m * DegToRad) * 0.000289;

            double trueLong = l0 + c;
            double omega = 125.04 - 1934.136 * t;
            double apparentLong = (trueLong - 0.00569 -
                                   0.00478 * Math.Sin(omega * DegToRad)) % 360.0;

            double meanObliq =
                23.0 + (26.0 + ((21.448 - t * (46.815 + t * (0.00059 - t * 0.001813)))) / 60.0) / 60.0;
            double obliq = meanObliq + 0.00256 * Math.Cos(omega * DegToRad);

            double y = Math.Tan(obliq * DegToRad / 2.0);
            y *= y;
            double eqTime = 4.0 * RadToDeg * (
                y * Math.Sin(2.0 * l0 * DegToRad) -
                2.0 * e * Math.Sin(m * DegToRad) +
                4.0 * e * y * Math.Sin(m * DegToRad) * Math.Cos(2.0 * l0 * DegToRad) -
                0.5 * y * y * Math.Sin(4.0 * l0 * DegToRad) -
                1.25 * e * e * Math.Sin(2.0 * m * DegToRad));

            return new SolarTerms
            {
                MeanLongitude = l0,
                MeanAnomaly = m,
                Eccentricity = e,
                ApparentLongitude = apparentLong,
                Obliquity = obliq,
                EquationOfTime = eqTime
            };
        }

        /// <summary>Solar altitude and azimuth for a Julian Day and position.</summary>
        public static SolarPosition SolarPosition(double julian, double latDeg, double lonDeg)
        {
            SolarTerms terms = ComputeSolarTerms(julian);

            double declination = Math.Asin(
                Math.Sin(terms.Obliquity * DegToRad) *
                Math.Sin(terms.ApparentLongitude * DegToRad)) * RadToDeg;

            double minutesUtc = (julian + 0.5 - Math.Floor(julian + 0.5)) * 1440.0;
            // Positive modulo: C#'s % keeps the dividend's sign, so for
            // western longitudes the raw sum is negative and a plain %
            // would give a negative true solar time.  The hour angle
            // would then be near -266 degrees instead of +94: cos() and
            // therefore the altitude are unchanged, but the azimuth
            // branch below flips.  The Python reference uses Python's %
            // (sign of the divisor), which Mod reproduces.
            double trueSolarTime =
                Mod(minutesUtc + terms.EquationOfTime + 4.0 * lonDeg, 1440.0);
            double hourAngle = trueSolarTime / 4.0 - 180.0;

            double lat = latDeg * DegToRad;
            double dec = declination * DegToRad;
            double ha = hourAngle * DegToRad;

            double cosZenith = Clamp(
                Math.Sin(lat) * Math.Sin(dec) +
                Math.Cos(lat) * Math.Cos(dec) * Math.Cos(ha), -1.0, 1.0);
            double zenith = Math.Acos(cosZenith);
            double altitude = 90.0 - zenith * RadToDeg;

            double sinZenith = Math.Sin(zenith);
            double azimuth;
            if (Math.Abs(sinZenith) < 1e-9)
            {
                azimuth = 180.0;
            }
            else
            {
                double cosAz = Clamp(
                    (Math.Sin(lat) * cosZenith - Math.Sin(dec)) /
                    (Math.Cos(lat) * sinZenith), -1.0, 1.0);
                azimuth = Math.Acos(cosAz) * RadToDeg;
                if (hourAngle > 0.0)
                {
                    azimuth = 360.0 - azimuth;
                }
            }

            return new SolarPosition(altitude, azimuth, declination, hourAngle,
                                     terms.EquationOfTime);
        }

        /// <summary>Low-precision lunar position (Meeus chapter 47).</summary>
        /// <summary>
        /// Approximate TT - UT1 in seconds (Espenak and Meeus polynomials).
        ///
        /// The Meeus algorithms are defined in Terrestrial Time; the device
        /// clock is in UTC.  The difference is about 74 seconds in 2024, which
        /// is worth roughly ten minutes of lunar motion.
        /// </summary>
        public static double DeltaTSeconds(int year, double month)
        {
            double y = year + (month - 1) / 12.0;

            if (y < 1900.0)
            {
                double t = y - 1860.0;
                return 7.62 + 0.5737 * t - 0.251754 * t * t + 0.01680668 * t * t * t
                       - 0.0004473624 * t * t * t * t + t * t * t * t * t / 233174.0;
            }

            if (y < 1920.0)
            {
                double t = y - 1900.0;
                return -2.79 + 1.494119 * t - 0.0598939 * t * t + 0.0061966 * t * t * t
                       - 0.000197 * t * t * t * t;
            }

            if (y < 1941.0)
            {
                double t = y - 1920.0;
                return 21.20 + 0.84493 * t - 0.076100 * t * t + 0.0020936 * t * t * t;
            }

            if (y < 1961.0)
            {
                double t = y - 1950.0;
                return 29.07 + 0.407 * t - t * t / 233.0 + t * t * t / 2547.0;
            }

            if (y < 1986.0)
            {
                double t = y - 1975.0;
                return 45.45 + 1.067 * t - t * t / 260.0 - t * t * t / 718.0;
            }

            if (y < 2005.0)
            {
                double t = y - 2000.0;
                return 63.86 + 0.3345 * t - 0.060374 * t * t + 0.0017275 * t * t * t
                       + 0.000651814 * t * t * t * t + 0.00002373599 * t * t * t * t * t;
            }

            if (y < 2050.0)
            {
                double t = y - 2000.0;
                return 62.92 + 0.32217 * t + 0.005589 * t * t;
            }

            if (y < 2150.0)
            {
                double u = (y - 1820.0) / 100.0;
                return -20.0 + 32.0 * u * u - 0.5628 * (2150.0 - y);
            }

            double uFar = (y - 1820.0) / 100.0;
            return -20.0 + 32.0 * uFar * uFar;
        }

        /// <summary>Julian Day in Terrestrial Time for a UTC DateTime.</summary>
        public static double JulianDayTerrestrial(DateTime utc)
        {
            DateTime t = utc.Kind == DateTimeKind.Utc
                ? utc
                : DateTime.SpecifyKind(utc, DateTimeKind.Utc);
            return JulianDayFromDateTime(t) + DeltaTSeconds(t.Year, t.Month) / 86400.0;
        }

        /// <summary>
        /// Geocentric ecliptic longitude, latitude and distance of the Moon.
        ///
        /// Implements the complete table 47.A / 47.B series from Meeus,
        /// *Astronomical Algorithms* (2nd edition), chapter 47.  The
        /// implementation reproduces Meeus's own worked example
        /// (1992 April 12.0 TD) to six decimal places.
        /// </summary>
        public static void MoonEclipticalPosition(double julian, out double longitudeDegrees,
                                                  out double latitudeDegrees,
                                                  out double distanceKm)
        {
            double t = (julian - 2451545.0) / 36525.0;

            double lp = 218.3164477 +
                        (481267.88123421 + (-0.0015786 + (1.0 / 538841.0 - t / 65194000.0) * t) * t) * t;
            double d = 297.8501921 +
                       (445267.1114034 + (-0.0018819 + (1.0 / 545868.0 - t / 113065000.0) * t) * t) * t;
            double m = 357.5291092 + (35999.0502909 + (-0.0001536 + t / 24490000.0) * t) * t;
            double mp = 134.9633964 +
                        (477198.8675055 + (0.0087414 + (1.0 / 69699.0 - t / 14712000.0) * t) * t) * t;
            double f = 93.2720950 +
                       (483202.0175233 + (-0.0036539 + (-1.0 / 3526000.0 + t / 863310000.0) * t) * t) * t;

            double a1 = 119.75 + 131.849 * t;
            double a2 = 53.09 + 479264.290 * t;
            double a3 = 313.45 + 481266.484 * t;

            double ecc = 1.0 + (-0.002516 - 0.0000074 * t) * t;
            double ecc2 = ecc * ecc;

            double argD = d * DegToRad;
            double argM = m * DegToRad;
            double argMp = mp * DegToRad;
            double argF = f * DegToRad;

            double sigmaL = 0.0;
            double sigmaR = 0.0;

            foreach (LunarLongitudeTerm term in EarthLunarTables.LongitudeDistance)
            {
                double argument = term.D * argD + term.M * argM +
                                  term.Mp * argMp + term.F * argF;
                double coefL = term.SigmaL;
                double coefR = term.SigmaR;

                if (Math.Abs(term.M) == 1)
                {
                    coefL *= ecc;
                    coefR *= ecc;
                }
                else if (Math.Abs(term.M) == 2)
                {
                    coefL *= ecc2;
                    coefR *= ecc2;
                }

                sigmaL += coefL * Math.Sin(argument);
                sigmaR += coefR * Math.Cos(argument);
            }

            sigmaL += 3958.0 * Math.Sin(a1 * DegToRad)
                      + 1962.0 * Math.Sin(lp * DegToRad - argF)
                      + 318.0 * Math.Sin(a2 * DegToRad);

            double sigmaB = 0.0;
            foreach (LunarLatitudeTerm term in EarthLunarTables.Latitude)
            {
                double argument = term.D * argD + term.M * argM +
                                  term.Mp * argMp + term.F * argF;
                double coefB = term.SigmaB;

                if (Math.Abs(term.M) == 1)
                {
                    coefB *= ecc;
                }
                else if (Math.Abs(term.M) == 2)
                {
                    coefB *= ecc2;
                }

                sigmaB += coefB * Math.Sin(argument);
            }

            sigmaB += -2235.0 * Math.Sin(lp * DegToRad)
                      + 382.0 * Math.Sin(a3 * DegToRad)
                      + 175.0 * Math.Sin(a1 * DegToRad - argF)
                      + 175.0 * Math.Sin(a1 * DegToRad + argF)
                      + 127.0 * Math.Sin(lp * DegToRad - argMp)
                      - 115.0 * Math.Sin(lp * DegToRad + argMp);

            longitudeDegrees = Mod(lp, 360.0) + sigmaL / 1000000.0;
            latitudeDegrees = sigmaB / 1000000.0;
            distanceKm = 385000.56 + sigmaR / 1000.0;
        }

        /// <summary>Name the lunar phase from the Sun-Moon elongation.</summary>
        public static string LunarPhaseName(double elongationDegrees)
        {
            double elongation = Mod(elongationDegrees, 360.0);
            if (elongation < 22.5 || elongation >= 337.5)
            {
                return "New Moon";
            }

            if (elongation < 67.5)
            {
                return "Waxing Crescent";
            }

            if (elongation < 112.5)
            {
                return "First Quarter";
            }

            if (elongation < 157.5)
            {
                return "Waxing Gibbous";
            }

            if (elongation < 202.5)
            {
                return "Full Moon";
            }

            if (elongation < 247.5)
            {
                return "Waning Gibbous";
            }

            if (elongation < 292.5)
            {
                return "Last Quarter";
            }

            return "Waning Crescent";
        }

        /// <summary>
        /// Illuminated fraction of the lunar disc, from the geocentric phase
        /// angle rather than a crude elongation approximation.
        /// </summary>
        public static double IlluminatedFraction(double elongationDegrees, double distanceKm)
        {
            double psi = Mod(elongationDegrees, 360.0) * DegToRad;
            double r = EarthLunarTables.MeanSunDistanceKm;
            double delta = Math.Max(distanceKm, 1.0);

            double denominator = delta - r * Math.Cos(psi);
            if (denominator == 0.0)
            {
                return 0.0;
            }

            double phaseAngle = Math.Atan2(r * Math.Sin(psi), denominator);
            return (1.0 + Math.Cos(phaseAngle)) / 2.0;
        }

        /// <summary>
        /// Lunar position, illuminated fraction and phase for a Julian Day in
        /// Terrestrial Time.
        /// </summary>
        public static LunarPosition LunarPosition(double julian, double latDeg, double lonDeg)
        {
            MoonEclipticalPosition(julian, out double longitude, out double latitude,
                                   out double distanceKm);

            double obliquity = ComputeSolarTerms(julian).Obliquity;
            double eps = obliquity * DegToRad;

            double ra = Math.Atan2(
                Math.Sin(longitude * DegToRad) * Math.Cos(eps) -
                Math.Tan(latitude * DegToRad) * Math.Sin(eps),
                Math.Cos(longitude * DegToRad)) * RadToDeg;
            double dec = Math.Asin(
                Math.Sin(latitude * DegToRad) * Math.Cos(eps) +
                Math.Cos(latitude * DegToRad) * Math.Sin(eps) *
                Math.Sin(longitude * DegToRad)) * RadToDeg;

            double t = (julian - 2451545.0) / 36525.0;
            double gmst = (280.46061837 +
                           360.98564736629 * (julian - 2451545.0) +
                           0.000387933 * t * t -
                           t * t * t / 38710000.0) % 360.0;
            double hourAngle = Mod(gmst + lonDeg - ra, 360.0);

            double lat = latDeg * DegToRad;
            double decRad = dec * DegToRad;
            double ha = hourAngle * DegToRad;

            double cosZenith = Clamp(
                Math.Sin(lat) * Math.Sin(decRad) +
                Math.Cos(lat) * Math.Cos(decRad) * Math.Cos(ha), -1.0, 1.0);
            double zenith = Math.Acos(cosZenith);
            double altitude = 90.0 - zenith * RadToDeg;

            double sinZenith = Math.Sin(zenith);
            double azimuth;
            if (Math.Abs(sinZenith) < 1e-9)
            {
                azimuth = 180.0;
            }
            else
            {
                double cosAz = Clamp(
                    (Math.Sin(lat) * cosZenith - Math.Sin(decRad)) /
                    (Math.Cos(lat) * sinZenith), -1.0, 1.0);
                azimuth = Math.Acos(cosAz) * RadToDeg;
                if (hourAngle > 0.0)
                {
                    azimuth = 360.0 - azimuth;
                }
            }

            double sunLongitude = ComputeSolarTerms(julian).ApparentLongitude;
            double elongation = Mod(longitude - sunLongitude, 360.0);
            double illuminated = IlluminatedFraction(elongation, distanceKm);

            return new LunarPosition(altitude, azimuth, illuminated,
                                     LunarPhaseName(elongation));
        }

        /// <summary>Positive modulo.</summary>
        internal static double Mod(double value, double modulus)
        {
            double result = value % modulus;
            return result < 0.0 ? result + modulus : result;
        }


        public static double Clamp(double value, double min, double max)
        {
            if (value < min)
            {
                return min;
            }

            return value > max ? max : value;
        }
    }

    /// <summary>A geodetic position: latitude/longitude in degrees, height in metres.</summary>
    public readonly struct GeodeticPosition
    {
        public readonly double Latitude;
        public readonly double Longitude;
        public readonly double Height;

        public GeodeticPosition(double latitude, double longitude, double height)
        {
            Latitude = latitude;
            Longitude = longitude;
            Height = height;
        }

        public override string ToString()
        {
            return string.Format(
                "{0:F6}, {1:F6} @ {2:F2} m",
                Latitude, Longitude, Height);
        }
    }

    /// <summary>A double-precision vector, independent of UnityEngine types.</summary>
    public readonly struct Vector3Double
    {
        public readonly double X;
        public readonly double Y;
        public readonly double Z;

        public Vector3Double(double x, double y, double z)
        {
            X = x;
            Y = y;
            Z = z;
        }

        public override string ToString()
        {
            return string.Format("({0:F6}, {1:F6}, {2:F6})", X, Y, Z);
        }
    }

    /// <summary>Solar position result.</summary>
    public readonly struct SolarPosition
    {
        public readonly double AltitudeDegrees;
        public readonly double AzimuthDegrees;
        public readonly double DeclinationDegrees;
        public readonly double HourAngleDegrees;
        public readonly double EquationOfTimeMinutes;

        public SolarPosition(double altitude, double azimuth, double declination,
                             double hourAngle, double equationOfTime)
        {
            AltitudeDegrees = altitude;
            AzimuthDegrees = azimuth;
            DeclinationDegrees = declination;
            HourAngleDegrees = hourAngle;
            EquationOfTimeMinutes = equationOfTime;
        }

        public bool IsUp => AltitudeDegrees > 0.0;
    }

    /// <summary>Lunar position result.</summary>
    public readonly struct LunarPosition
    {
        public readonly double AltitudeDegrees;
        public readonly double AzimuthDegrees;
        public readonly double IlluminatedFraction;
        public readonly string PhaseName;

        public LunarPosition(double altitude, double azimuth, double illuminated,
                             string phaseName)
        {
            AltitudeDegrees = altitude;
            AzimuthDegrees = azimuth;
            IlluminatedFraction = illuminated;
            PhaseName = phaseName;
        }
    }
}
