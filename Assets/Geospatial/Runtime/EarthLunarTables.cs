// EARTH - periodic-term tables for the lunar position.
//
// These are the tables published in Jean Meeus, *Astronomical Algorithms*
// (2nd edition), chapter 47, tables 47.A and 47.B.  They are astronomical
// constants, reproduced so that the Unity client and the offline Python
// pipeline compute an identical lunar position.
//
// Table 47.A rows are (D, M, M', F, sigmaL, sigmaR):
//   D  = mean elongation of the Moon
//   M  = mean anomaly of the Sun
//   M' = mean anomaly of the Moon
//   F  = argument of latitude of the Moon
// sigmaL is in units of 1e-6 degrees, sigmaR in units of 1e-3 km.
//
// Table 47.B rows are (D, M, M', F, sigmaB) with sigmaB in 1e-6 degrees.

namespace EARTH.Geospatial
{
    /// <summary>One row of Meeus table 47.A.</summary>
    public readonly struct LunarLongitudeTerm
    {
        public readonly int D;
        public readonly int M;
        public readonly int Mp;
        public readonly int F;
        public readonly double SigmaL;
        public readonly double SigmaR;

        public LunarLongitudeTerm(int d, int m, int mp, int f, double sigmaL, double sigmaR)
        {
            D = d;
            M = m;
            Mp = mp;
            F = f;
            SigmaL = sigmaL;
            SigmaR = sigmaR;
        }
    }

    /// <summary>One row of Meeus table 47.B.</summary>
    public readonly struct LunarLatitudeTerm
    {
        public readonly int D;
        public readonly int M;
        public readonly int Mp;
        public readonly int F;
        public readonly double SigmaB;

        public LunarLatitudeTerm(int d, int m, int mp, int f, double sigmaB)
        {
            D = d;
            M = m;
            Mp = mp;
            F = f;
            SigmaB = sigmaB;
        }
    }

    /// <summary>The Meeus chapter 47 periodic-term tables.</summary>
    public static class EarthLunarTables
    {
        /// <summary>Mean distance of the Sun from the Earth in kilometres (IAU 2012).</summary>
        public const double MeanSunDistanceKm = 149597870.7;

        public static readonly LunarLongitudeTerm[] LongitudeDistance =
        {
            new LunarLongitudeTerm(0, 0, 1, 0, 6288774.0, -20905355.0),
            new LunarLongitudeTerm(2, 0, -1, 0, 1274027.0, -3699111.0),
            new LunarLongitudeTerm(2, 0, 0, 0, 658314.0, -2955968.0),
            new LunarLongitudeTerm(0, 0, 2, 0, 213618.0, -569925.0),
            new LunarLongitudeTerm(0, 1, 0, 0, -185116.0, 48888.0),
            new LunarLongitudeTerm(0, 0, 0, 2, -114332.0, -3149.0),
            new LunarLongitudeTerm(2, 0, -2, 0, 58793.0, 246158.0),
            new LunarLongitudeTerm(2, -1, -1, 0, 57066.0, -152138.0),
            new LunarLongitudeTerm(2, 0, 1, 0, 53322.0, -170733.0),
            new LunarLongitudeTerm(2, -1, 0, 0, 45758.0, -204586.0),
            new LunarLongitudeTerm(0, 1, -1, 0, -40923.0, -129620.0),
            new LunarLongitudeTerm(1, 0, 0, 0, -34720.0, 108743.0),
            new LunarLongitudeTerm(0, 1, 1, 0, -30383.0, 104755.0),
            new LunarLongitudeTerm(2, 0, 0, -2, 15327.0, 10321.0),
            new LunarLongitudeTerm(0, 0, 1, 2, -12528.0, 0.0),
            new LunarLongitudeTerm(0, 0, 1, -2, 10980.0, 79661.0),
            new LunarLongitudeTerm(4, 0, -1, 0, 10675.0, -34782.0),
            new LunarLongitudeTerm(0, 0, 3, 0, 10034.0, -23210.0),
            new LunarLongitudeTerm(4, 0, -2, 0, 8548.0, -21636.0),
            new LunarLongitudeTerm(2, 1, -1, 0, -7888.0, 24208.0),
            new LunarLongitudeTerm(2, 1, 0, 0, -6766.0, 30824.0),
            new LunarLongitudeTerm(1, 0, -1, 0, -5163.0, -8379.0),
            new LunarLongitudeTerm(1, 1, 0, 0, 4987.0, -16675.0),
            new LunarLongitudeTerm(2, -1, 1, 0, 4036.0, -12831.0),
            new LunarLongitudeTerm(2, 0, 2, 0, 3994.0, -10445.0),
            new LunarLongitudeTerm(4, 0, 0, 0, 3861.0, -11650.0),
            new LunarLongitudeTerm(2, 0, -3, 0, 3665.0, 14403.0),
            new LunarLongitudeTerm(0, 1, -2, 0, -2689.0, -7003.0),
            new LunarLongitudeTerm(2, 0, -1, 2, -2602.0, 0.0),
            new LunarLongitudeTerm(2, -1, -2, 0, 2390.0, 10056.0),
            new LunarLongitudeTerm(1, 0, 1, 0, -2348.0, 6322.0),
            new LunarLongitudeTerm(2, -2, 0, 0, 2236.0, -9884.0),
            new LunarLongitudeTerm(0, 1, 2, 0, -2120.0, 5751.0),
            new LunarLongitudeTerm(0, 2, 0, 0, -2069.0, 0.0),
            new LunarLongitudeTerm(2, -2, -1, 0, 2048.0, -4950.0),
            new LunarLongitudeTerm(2, 0, 1, -2, -1773.0, 4130.0),
            new LunarLongitudeTerm(2, 0, 0, 2, -1595.0, 0.0),
            new LunarLongitudeTerm(4, -1, -1, 0, 1215.0, -3958.0),
            new LunarLongitudeTerm(0, 0, 2, 2, -1110.0, 0.0),
            new LunarLongitudeTerm(3, 0, -1, 0, -892.0, 3258.0),
            new LunarLongitudeTerm(2, 1, 1, 0, -810.0, 2616.0),
            new LunarLongitudeTerm(4, -1, -2, 0, 759.0, -1897.0),
            new LunarLongitudeTerm(0, 2, -1, 0, -713.0, -2117.0),
            new LunarLongitudeTerm(2, 2, -1, 0, -700.0, 2354.0),
            new LunarLongitudeTerm(2, 1, -2, 0, 691.0, 0.0),
            new LunarLongitudeTerm(2, -1, 0, -2, 596.0, 0.0),
            new LunarLongitudeTerm(4, 0, 1, 0, 549.0, -1423.0),
            new LunarLongitudeTerm(0, 0, 4, 0, 537.0, -1117.0),
            new LunarLongitudeTerm(4, -1, 0, 0, 520.0, -1571.0),
            new LunarLongitudeTerm(1, 0, -2, 0, -487.0, -1739.0),
            new LunarLongitudeTerm(2, 1, 0, -2, -399.0, 0.0),
            new LunarLongitudeTerm(0, 0, 2, -2, -381.0, -4421.0),
            new LunarLongitudeTerm(1, 1, 1, 0, 351.0, 0.0),
            new LunarLongitudeTerm(3, 0, -2, 0, -340.0, 0.0),
            new LunarLongitudeTerm(4, 0, -3, 0, 330.0, 0.0),
            new LunarLongitudeTerm(2, -1, 2, 0, 327.0, 0.0),
            new LunarLongitudeTerm(0, 2, 1, 0, -323.0, 1165.0),
            new LunarLongitudeTerm(1, 1, -1, 0, 299.0, 0.0),
            new LunarLongitudeTerm(2, 0, 3, 0, 294.0, 0.0),
            new LunarLongitudeTerm(2, 0, -1, -2, 0.0, 8752.0),
        };

        public static readonly LunarLatitudeTerm[] Latitude =
        {
            new LunarLatitudeTerm(0, 0, 0, 1, 5128122.0),
            new LunarLatitudeTerm(0, 0, 1, 1, 280602.0),
            new LunarLatitudeTerm(0, 0, 1, -1, 277693.0),
            new LunarLatitudeTerm(2, 0, 0, -1, 173237.0),
            new LunarLatitudeTerm(2, 0, -1, 1, 55413.0),
            new LunarLatitudeTerm(2, 0, -1, -1, 46271.0),
            new LunarLatitudeTerm(2, 0, 0, 1, 32573.0),
            new LunarLatitudeTerm(0, 0, 2, 1, 17198.0),
            new LunarLatitudeTerm(2, 0, 1, -1, 9266.0),
            new LunarLatitudeTerm(0, 0, 2, -1, 8822.0),
            new LunarLatitudeTerm(2, -1, 0, -1, 8216.0),
            new LunarLatitudeTerm(2, 0, -2, -1, 4324.0),
            new LunarLatitudeTerm(2, 0, 1, 1, 4200.0),
            new LunarLatitudeTerm(2, 1, 0, -1, -3359.0),
            new LunarLatitudeTerm(2, -1, -1, 1, 2463.0),
            new LunarLatitudeTerm(2, -1, 0, 1, 2211.0),
            new LunarLatitudeTerm(2, -1, -1, -1, 2065.0),
            new LunarLatitudeTerm(0, 1, -1, -1, -1870.0),
            new LunarLatitudeTerm(4, 0, -1, -1, 1828.0),
            new LunarLatitudeTerm(0, 1, 0, 1, -1794.0),
            new LunarLatitudeTerm(0, 0, 0, 3, -1749.0),
            new LunarLatitudeTerm(0, 1, -1, 1, -1565.0),
            new LunarLatitudeTerm(1, 0, 0, 1, -1491.0),
            new LunarLatitudeTerm(0, 1, 1, 1, -1475.0),
            new LunarLatitudeTerm(0, 1, 1, -1, -1410.0),
            new LunarLatitudeTerm(0, 1, 0, -1, -1344.0),
            new LunarLatitudeTerm(1, 0, 0, -1, -1335.0),
            new LunarLatitudeTerm(0, 0, 3, 1, 1107.0),
            new LunarLatitudeTerm(4, 0, 0, -1, 1021.0),
            new LunarLatitudeTerm(4, 0, -1, 1, 833.0),
            new LunarLatitudeTerm(0, 0, 1, -3, 777.0),
            new LunarLatitudeTerm(4, 0, -2, 1, 671.0),
            new LunarLatitudeTerm(2, 0, 0, -3, 607.0),
            new LunarLatitudeTerm(2, 0, 2, -1, 596.0),
            new LunarLatitudeTerm(2, -1, 1, -1, 491.0),
            new LunarLatitudeTerm(2, 0, -2, 1, -451.0),
            new LunarLatitudeTerm(0, 0, 3, -1, 439.0),
            new LunarLatitudeTerm(2, 0, 2, 1, 422.0),
            new LunarLatitudeTerm(2, 0, -3, -1, 421.0),
            new LunarLatitudeTerm(2, 1, -1, 1, -366.0),
            new LunarLatitudeTerm(2, 1, 0, 1, -351.0),
            new LunarLatitudeTerm(4, 0, 0, 1, 331.0),
            new LunarLatitudeTerm(2, -1, 1, 1, 315.0),
            new LunarLatitudeTerm(2, -2, 0, -1, 302.0),
            new LunarLatitudeTerm(0, 0, 1, 3, -283.0),
            new LunarLatitudeTerm(2, 1, 1, -1, -229.0),
            new LunarLatitudeTerm(1, 1, 0, -1, 223.0),
            new LunarLatitudeTerm(1, 1, 0, 1, 223.0),
            new LunarLatitudeTerm(0, 1, -2, -1, -220.0),
            new LunarLatitudeTerm(2, 1, -1, -1, -220.0),
            new LunarLatitudeTerm(1, 0, 1, 1, -185.0),
            new LunarLatitudeTerm(2, -1, -2, -1, 181.0),
            new LunarLatitudeTerm(0, 1, 2, 1, -177.0),
            new LunarLatitudeTerm(4, 0, -2, -1, 176.0),
            new LunarLatitudeTerm(4, -1, -1, -1, 166.0),
            new LunarLatitudeTerm(1, 0, 1, -1, -164.0),
            new LunarLatitudeTerm(4, 0, 1, -1, 132.0),
            new LunarLatitudeTerm(1, 0, -1, -1, -119.0),
            new LunarLatitudeTerm(4, -1, 0, -1, 115.0),
            new LunarLatitudeTerm(2, -2, 0, 1, 107.0),
        };
    }
}
