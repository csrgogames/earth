"""WGS84 geodesy primitives for the EARTH project.

This module is the single source of truth for coordinate mathematics in the
offline data pipeline.  The Unity runtime carries a byte-for-byte equivalent
implementation in ``Assets/Geospatial/Runtime/EarthGeodetic.cs``; the two are
kept in sync by the golden-vector tests in ``Tests/Geospatial`` (Python) and
``Assets/Geospatial/Tests/EditMode`` (C#).

Conventions
-----------
* Angles are **degrees** at every public API boundary (matching the raster and
  vector tooling).  Internal trigonometry converts to radians explicitly.
* Heights are **metres** above the WGS84 ellipsoid unless a function name or
  docstring says otherwise.
* ``ecef`` is Earth-Centred Earth-Fixed (ECEF) metres.
* ``enu`` is a local topocentric tangent frame: x = East, y = North,
  z = Up.

Vertical datum
--------------
Everything in this project is expressed as **ellipsoidal height** (height above
the WGS84 ellipsoid).  Source datasets that publish orthometric (geoid) heights
are converted with a geoid model during preprocessing; see
``DataPipeline/earthpy/demio.py`` and ``Documentation/DATA_QUALITY.md``.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Dict, Tuple

from .lunar_tables import (
    LATITUDE_TERMS,
    LONGITUDE_DISTANCE_TERMS,
    MEAN_SUN_DISTANCE_KM,
)

# --------------------------------------------------------------------------
# WGS84 defining parameters (NIMA TR8350.2 / NGA.STND.0036_1.0.0)
# --------------------------------------------------------------------------
WGS84_SEMI_MAJOR_AXIS = 6378137.0
WGS84_FLATTENING = 1.0 / 298.257223563
WGS84_SEMI_MINOR_AXIS = WGS84_SEMI_MAJOR_AXIS * (1.0 - WGS84_FLATTENING)
WGS84_ECCENTRICITY_SQUARED = WGS84_FLATTENING * (2.0 - WGS84_FLATTENING)
WGS84_SECOND_ECCENTRICITY_SQUARED = (
    WGS84_ECCENTRICITY_SQUARED / (1.0 - WGS84_ECCENTRICITY_SQUARED)
)

# Mean radius of the WGS84 sphere (used for great-circle shortcuts only).
WGS84_MEAN_RADIUS = 6371008.8

_DEG = math.pi / 180.0
_RAD = 180.0 / math.pi


# --------------------------------------------------------------------------
# Small helpers
# --------------------------------------------------------------------------
def wrap_longitude(degrees: float) -> float:
    """Wrap a longitude into the half-open interval [-180, 180).

    ``-180`` is preserved as ``-180`` and ``180`` becomes ``-180`` so that the
    result is always a single representative of the circle.  This matters at
    the antimeridian: a tile whose eastern edge is exactly +180 degrees must
    produce the same longitude as the western edge of the next tile.
    """
    lon = math.fmod(degrees + 180.0, 360.0)
    if lon < 0.0:
        lon += 360.0
    return lon - 180.0


def clamp(value: float, low: float, high: float) -> float:
    return low if value < low else (high if value > high else value)


# --------------------------------------------------------------------------
# Geodetic <-> ECEF
# --------------------------------------------------------------------------
def geodetic_to_ecef(lat_deg: float, lon_deg: float, height: float = 0.0) -> Tuple[float, float, float]:
    """Convert WGS84 geodetic coordinates to ECEF metres.

    Uses the closed-form ellipsoid-to-Cartesian transform (Heikkinen / Zhu),
    which is exact to double precision for all terrestrial heights.
    """
    lat = lat_deg * _DEG
    lon = lon_deg * _DEG
    sin_lat = math.sin(lat)
    cos_lat = math.cos(lat)

    # Radius of curvature in the prime vertical.
    n = WGS84_SEMI_MAJOR_AXIS / math.sqrt(
        1.0 - WGS84_ECCENTRICITY_SQUARED * sin_lat * sin_lat
    )

    x = (n + height) * cos_lat * math.cos(lon)
    y = (n + height) * cos_lat * math.sin(lon)
    z = (n * (1.0 - WGS84_ECCENTRICITY_SQUARED) + height) * sin_lat
    return x, y, z


def ecef_to_geodetic(x: float, y: float, z: float) -> Tuple[float, float, float]:
    """Convert ECEF metres to WGS84 geodetic (lat, lon, height).

    Implements Bowring's closed-form approximation followed by a fixed number
    of Newton refinements.  The result is accurate to well under a millimetre
    for |height| < 10 km and to under a centimetre for the altitude range that
    matters for this project (terrain up to ~9 km, bathymetry down to ~11 km).
    """
    a = WGS84_SEMI_MAJOR_AXIS
    b = WGS84_SEMI_MINOR_AXIS
    e2 = WGS84_ECCENTRICITY_SQUARED
    ep2 = WGS84_SECOND_ECCENTRICITY_SQUARED

    # Special case: on the polar axis.
    if x == 0.0 and y == 0.0:
        sign = 1.0 if z >= 0.0 else -1.0
        return sign * 90.0, 0.0, abs(z) - b

    r = math.hypot(x, y)
    e4 = e2 * e2

    # Bowring's initial estimate.
    theta = math.atan2(z * a, r * b)
    sin_theta = math.sin(theta)
    cos_theta = math.cos(theta)
    lat = math.atan2(
        z + ep2 * b * sin_theta**3, r - e2 * a * cos_theta**3
    )

    # Newton refinement on the geodetic latitude.
    for _ in range(5):
        sin_lat = math.sin(lat)
        n = a / math.sqrt(1.0 - e2 * sin_lat * sin_lat)
        height = r / math.cos(lat) - n
        lat_new = math.atan2(z, r * (1.0 - e2 * n / (n + height)))
        if abs(lat_new - lat) < 1e-15:
            lat = lat_new
            break
        lat = lat_new

    sin_lat = math.sin(lat)
    n = a / math.sqrt(1.0 - e2 * sin_lat * sin_lat)
    height = r / math.cos(lat) - n
    lon = math.atan2(y, x)

    return lat * _RAD, lon * _RAD, height


# --------------------------------------------------------------------------
# Local tangent (ENU) frame
# --------------------------------------------------------------------------
@dataclass(frozen=True)
class LocalTangentFrame:
    """A local topocentric frame anchored to a geodetic origin.

    ``x`` points east, ``y`` points north and ``z`` points up along the
    ellipsoid normal at the origin.  Physics, character movement and camera
    rigs all operate inside this frame so that Unity's single-precision world
    coordinates never have to represent planetary-scale distances.
    """

    lat_deg: float
    lon_deg: float
    height: float = 0.0

    # -- rotation matrix ---------------------------------------------------
    @property
    def rotation(self) -> Tuple[Tuple[float, float, float], ...]:
        """Rows of the ECEF -> ENU rotation matrix (east, north, up)."""
        lat = self.lat_deg * _DEG
        lon = self.lon_deg * _DEG
        sin_lat, cos_lat = math.sin(lat), math.cos(lat)
        sin_lon, cos_lon = math.sin(lon), math.cos(lon)
        return (
            (-sin_lon, cos_lon, 0.0),
            (-sin_lat * cos_lon, -sin_lat * sin_lon, cos_lat),
            (cos_lat * cos_lon, cos_lat * sin_lon, sin_lat),
        )

    # -- conversions -------------------------------------------------------
    def ecef_to_local(self, x: float, y: float, z: float) -> Tuple[float, float, float]:
        """Project an ECEF point into this frame."""
        ox, oy, oz = geodetic_to_ecef(self.lat_deg, self.lon_deg, self.height)
        dx, dy, dz = x - ox, y - oy, z - oz
        (a0, a1, a2), (b0, b1, b2), (c0, c1, c2) = self.rotation
        return (
            a0 * dx + a1 * dy + a2 * dz,
            b0 * dx + b1 * dy + b2 * dz,
            c0 * dx + c1 * dy + c2 * dz,
        )

    def local_to_ecef(self, x: float, y: float, z: float) -> Tuple[float, float, float]:
        """Inverse of :meth:`ecef_to_local`."""
        ox, oy, oz = geodetic_to_ecef(self.lat_deg, self.lon_deg, self.height)
        (a0, a1, a2), (b0, b1, b2), (c0, c1, c2) = self.rotation
        return (
            ox + a0 * x + b0 * y + c0 * z,
            oy + a1 * x + b1 * y + c1 * z,
            oz + a2 * x + b2 * y + c2 * z,
        )

    def geodetic_to_local(
        self, lat_deg: float, lon_deg: float, height: float
    ) -> Tuple[float, float, float]:
        """Convert geodetic coordinates into this frame."""
        x, y, z = geodetic_to_ecef(lat_deg, lon_deg, height)
        return self.ecef_to_local(x, y, z)

    def local_to_geodetic(
        self, x: float, y: float, z: float
    ) -> Tuple[float, float, float]:
        """Convert frame coordinates back to geodetic coordinates."""
        ex, ey, ez = self.local_to_ecef(x, y, z)
        return ecef_to_geodetic(ex, ey, ez)


# --------------------------------------------------------------------------
# Distance helpers
# --------------------------------------------------------------------------
def haversine_distance(
    lat1: float, lon1: float, lat2: float, lon2: float
) -> float:
    """Great-circle distance in metres between two geodetic positions."""
    p1 = lat1 * _DEG
    p2 = lat2 * _DEG
    dlat = (lat2 - lat1) * _DEG
    dlon = (lon2 - lon1) * _DEG
    a = (
        math.sin(dlat / 2.0) ** 2
        + math.cos(p1) * math.cos(p2) * math.sin(dlon / 2.0) ** 2
    )
    return 2.0 * WGS84_MEAN_RADIUS * math.asin(math.sqrt(clamp(a, 0.0, 1.0)))


def initial_bearing(
    lat1: float, lon1: float, lat2: float, lon2: float
) -> float:
    """Initial great-circle bearing from one position to another, in degrees.

    The bearing is measured clockwise from true north.  Note that the reverse
    bearing along a great circle is *not* simply ``bearing + 180``; use this
    function to obtain it.
    """
    p1 = lat1 * _DEG
    p2 = lat2 * _DEG
    dlon = (lon2 - lon1) * _DEG
    y = math.sin(dlon) * math.cos(p2)
    x = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dlon)
    return math.atan2(y, x) * _RAD


def destination_point(
    lat_deg: float, lon_deg: float, bearing_deg: float, distance_m: float
) -> Tuple[float, float]:
    """Point reached by travelling ``distance_m`` from a position on a bearing."""
    lat = lat_deg * _DEG
    lon = lon_deg * _DEG
    brng = bearing_deg * _DEG
    angular = distance_m / WGS84_MEAN_RADIUS
    lat2 = math.asin(
        math.sin(lat) * math.cos(angular)
        + math.cos(lat) * math.sin(angular) * math.cos(brng)
    )
    lon2 = lon + math.atan2(
        math.sin(brng) * math.sin(angular) * math.cos(lat),
        math.cos(angular) - math.sin(lat) * math.sin(lat2),
    )
    return lat2 * _RAD, wrap_longitude(lon2 * _RAD)


# --------------------------------------------------------------------------
# Time and solar position
# --------------------------------------------------------------------------
def julian_day(year: int, month: int, day: float) -> float:
    """Julian Day for a UTC calendar date (Gregorian calendar)."""
    if month <= 2:
        year -= 1
        month += 12
    a = year // 100
    b = 2 - a + (a // 4)
    return (
        math.floor(365.25 * (year + 4716))
        + math.floor(30.6001 * (month + 1))
        + day
        + b
        - 1524.5
    )


def julian_day_from_datetime(dt) -> float:
    """Julian Day from a ``datetime`` interpreted as UTC."""
    frac = (
        dt.hour
        + dt.minute / 60.0
        + (dt.second + dt.microsecond / 1e6) / 3600.0
    ) / 24.0
    return julian_day(dt.year, dt.month, dt.day) + frac


def delta_t_seconds(year: int, month: float) -> float:
    """Approximate TT - UT1 in seconds (Espenak and Meeus polynomials).

    The astronomical algorithms in Meeus, *Astronomical Algorithms*, are
    defined in Terrestrial Time; the application clock is in UTC.  The
    difference is about 69 seconds in 2024, which is worth about ten
    minutes of lunar motion - small, but enough to matter when the lunar
    phase is compared against published phase times.

    The piecewise polynomials follow the ones published by Fred Espenak at
    https://eclipse.gsfc.nasa.gov/SEcat5/deltatpoly.html.
    """
    y = year + (month - 1) / 12.0

    if y < 1900:
        t = y - 1860.0
        return (
            7.62
            + 0.5737 * t
            - 0.251754 * t ** 2
            + 0.01680668 * t ** 3
            - 0.0004473624 * t ** 4
            + t ** 5 / 233174.0
        )
    if y < 1920:
        t = y - 1900.0
        return (
            -2.79
            + 1.494119 * t
            - 0.0598939 * t ** 2
            + 0.0061966 * t ** 3
            - 0.000197 * t ** 4
        )
    if y < 1941:
        t = y - 1920.0
        return 21.20 + 0.84493 * t - 0.076100 * t ** 2 + 0.0020936 * t ** 3
    if y < 1961:
        t = y - 1950.0
        return 29.07 + 0.407 * t - t ** 2 / 233.0 + t ** 3 / 2547.0
    if y < 1986:
        t = y - 1975.0
        return 45.45 + 1.067 * t - t ** 2 / 260.0 - t ** 3 / 718.0
    if y < 2005:
        t = y - 2000.0
        return (
            63.86
            + 0.3345 * t
            - 0.060374 * t ** 2
            + 0.0017275 * t ** 3
            + 0.000651814 * t ** 4
            + 0.00002373599 * t ** 5
        )
    if y < 2050:
        t = y - 2000.0
        return 62.92 + 0.32217 * t + 0.005589 * t ** 2
    if y < 2150:
        u = (y - 1820.0) / 100.0
        return -20.0 + 32.0 * u * u - 0.5628 * (2150.0 - y)

    u = (y - 1820.0) / 100.0
    return -20.0 + 32.0 * u * u


def julian_day_terrestrial(dt) -> float:
    """Julian Day in Terrestrial Time for a UTC datetime.

    ``dt`` must be timezone aware and expressed in UTC.
    """
    return julian_day_from_datetime(dt) + delta_t_seconds(dt.year, dt.month) / 86400.0


@dataclass(frozen=True)
class SolarPosition:
    """Result of a solar position computation."""

    altitude_deg: float
    azimuth_deg: float
    declination_deg: float
    hour_angle_deg: float
    equation_of_time_minutes: float

    @property
    def is_up(self) -> bool:
        """True when the solar disc is above the horizon."""
        return self.altitude_deg > 0.0


def solar_terms(julian: float) -> Dict[str, float]:
    """Intermediate solar terms shared by the position and lunar algorithms.

    Implements the NOAA Solar Calculator equations (based on Meeus,
    *Astronomical Algorithms*, 2nd ed.).  Accuracy is approximately 0.01
    degrees for the years 1900-2100, which is far better than the fidelity of
    any consumer-grade shadow map.
    """
    t = (julian - 2451545.0) / 36525.0

    # Geometric mean longitude and anomaly of the Sun.
    l0 = (280.46646 + t * (36000.76983 + t * 0.0003032)) % 360.0
    m = 357.52911 + t * (35999.05029 - 0.0001537 * t)
    e = 0.016708634 - t * (0.000042037 + 0.0000001267 * t)

    # Equation of centre.
    c = (
        math.sin(m * _DEG) * (1.914602 - t * (0.004817 + 0.000014 * t))
        + math.sin(2 * m * _DEG) * (0.019993 - 0.000101 * t)
        + math.sin(3 * m * _DEG) * 0.000289
    )

    true_long = l0 + c
    omega = 125.04 - 1934.136 * t
    apparent_long = (true_long - 0.00569 - 0.00478 * math.sin(omega * _DEG)) % 360.0

    mean_obliq = (
        23.0
        + (26.0 + ((21.448 - t * (46.815 + t * (0.00059 - t * 0.001813)))) / 60.0) / 60.0
    )
    obliq = mean_obliq + 0.00256 * math.cos(omega * _DEG)

    # Equation of time (minutes).
    y = math.tan(obliq * _DEG / 2.0) ** 2
    eq_time = 4.0 * _RAD * (
        y * math.sin(2 * l0 * _DEG)
        - 2 * e * math.sin(m * _DEG)
        + 4 * e * y * math.sin(m * _DEG) * math.cos(2 * l0 * _DEG)
        - 0.5 * y * y * math.sin(4 * l0 * _DEG)
        - 1.25 * e * e * math.sin(2 * m * _DEG)
    )

    return {
        "t": t,
        "l0": l0,
        "m": m,
        "e": e,
        "apparent_longitude": apparent_long,
        "obliquity": obliq,
        "equation_of_time": eq_time,
    }


def solar_position(julian: float, lat_deg: float, lon_deg: float) -> SolarPosition:
    """Solar altitude/azimuth for a Julian Day and geodetic position."""
    terms = solar_terms(julian)
    l0 = terms["l0"]
    m = terms["m"]
    e = terms["e"]
    apparent_long = terms["apparent_longitude"]
    obliq = terms["obliquity"]
    eq_time = terms["equation_of_time"]

    declination = math.asin(
        math.sin(obliq * _DEG) * math.sin(apparent_long * _DEG)
    ) * _RAD

    # Local hour angle from UTC.
    minutes_utc = (julian + 0.5 - math.floor(julian + 0.5)) * 1440.0
    true_solar_time = (minutes_utc + eq_time + 4.0 * lon_deg) % 1440.0
    hour_angle = true_solar_time / 4.0 - 180.0

    lat = lat_deg * _DEG
    dec = declination * _DEG
    ha = hour_angle * _DEG

    cos_zenith = math.sin(lat) * math.sin(dec) + math.cos(lat) * math.cos(dec) * math.cos(ha)
    cos_zenith = clamp(cos_zenith, -1.0, 1.0)
    zenith = math.acos(cos_zenith)
    altitude = 90.0 - zenith * _RAD

    sin_zenith = math.sin(zenith)
    if abs(sin_zenith) < 1e-9:
        azimuth = 180.0
    else:
        cos_az = (math.sin(lat) * cos_zenith - math.sin(dec)) / (
            math.cos(lat) * sin_zenith
        )
        cos_az = clamp(cos_az, -1.0, 1.0)
        azimuth = math.acos(cos_az) * _RAD
        if hour_angle > 0.0:
            azimuth = 360.0 - azimuth

    return SolarPosition(
        altitude_deg=altitude,
        azimuth_deg=azimuth,
        declination_deg=declination,
        hour_angle_deg=hour_angle,
        equation_of_time_minutes=eq_time,
    )


@dataclass(frozen=True)
class LunarPosition:
    """Simplified lunar position and illuminated fraction."""

    altitude_deg: float
    azimuth_deg: float
    illuminated_fraction: float
    phase_name: str


def moon_ecliptical_position(julian: float) -> Tuple[float, float, float]:
    """Geocentric ecliptic longitude, latitude and distance of the Moon.

    Implements the full table 47.A / 47.B series from Jean Meeus,
    *Astronomical Algorithms* (2nd edition), chapter 47.

    Returns
    -------
    (longitude_degrees, latitude_degrees, distance_km)
    """
    t = (julian - 2451545.0) / 36525.0

    # Fundamental arguments (Meeus 47.1 - 47.5).
    lp = (
        218.3164477
        + (481267.88123421 + (-0.0015786 + (1.0 / 538841.0 - t / 65194000.0) * t) * t) * t
    )
    d = (
        297.8501921
        + (445267.1114034 + (-0.0018819 + (1.0 / 545868.0 - t / 113065000.0) * t) * t) * t
    )
    m = 357.5291092 + (35999.0502909 + (-0.0001536 + t / 24490000.0) * t) * t
    mp = (
        134.9633964
        + (477198.8675055 + (0.0087414 + (1.0 / 69699.0 - t / 14712000.0) * t) * t) * t
    )
    f = (
        93.2720950
        + (483202.0175233 + (-0.0036539 + (-1.0 / 3526000.0 + t / 863310000.0) * t) * t) * t
    )

    a1 = 119.75 + 131.849 * t
    a2 = 53.09 + 479264.290 * t
    a3 = 313.45 + 481266.484 * t

    # Eccentricity of the Earth's orbit and its square.
    ecc = 1.0 + (-0.002516 - 0.0000074 * t) * t
    ecc2 = ecc * ecc

    arguments = (math.radians(d), math.radians(m), math.radians(mp), math.radians(f))

    sigma_l = 0.0
    sigma_r = 0.0
    for cd, cm, cmp_, cf, coef_l, coef_r in LONGITUDE_DISTANCE_TERMS:
        argument = (
            cd * arguments[0]
            + cm * arguments[1]
            + cmp_ * arguments[2]
            + cf * arguments[3]
        )
        # Meeus 47: the eccentricity factor depends on the Sun's anomaly
        # coefficient; terms with M are scaled by E and terms with 2M by E^2.
        if abs(cm) == 1:
            coef_l *= ecc
            coef_r *= ecc
        elif abs(cm) == 2:
            coef_l *= ecc2
            coef_r *= ecc2

        sigma_l += coef_l * math.sin(argument)
        sigma_r += coef_r * math.cos(argument)

    # Additive terms for Venus, Jupiter and the Earth's flattening.
    sigma_l += (
        3958.0 * math.sin(math.radians(a1))
        + 1962.0 * math.sin(math.radians(lp) - arguments[3])
        + 318.0 * math.sin(math.radians(a2))
    )

    sigma_b = 0.0
    for cd, cm, cmp_, cf, coef_b in LATITUDE_TERMS:
        argument = (
            cd * arguments[0]
            + cm * arguments[1]
            + cmp_ * arguments[2]
            + cf * arguments[3]
        )
        if abs(cm) == 1:
            coef_b *= ecc
        elif abs(cm) == 2:
            coef_b *= ecc2

        sigma_b += coef_b * math.sin(argument)

    sigma_b += (
        -2235.0 * math.sin(math.radians(lp))
        + 382.0 * math.sin(math.radians(a3))
        + 175.0 * math.sin(math.radians(a1) - arguments[3])
        + 175.0 * math.sin(math.radians(a1) + arguments[3])
        + 127.0 * math.sin(math.radians(lp) - arguments[2])
        - 115.0 * math.sin(math.radians(lp) + arguments[2])
    )

    longitude = (lp % 360.0) + sigma_l / 1000000.0
    latitude = sigma_b / 1000000.0
    distance_km = 385000.56 + sigma_r / 1000.0

    return longitude, latitude, distance_km


def lunar_phase_name(elongation_degrees: float) -> str:
    """Name the lunar phase from the Sun-Moon elongation.

    The elongation is 0 degrees at new moon and 180 degrees at full moon.
    Waxing phases have the Moon east of the Sun (elongation 0 to 180).
    """
    elongation = elongation_degrees % 360.0
    if elongation < 22.5 or elongation >= 337.5:
        return "New Moon"
    if elongation < 67.5:
        return "Waxing Crescent"
    if elongation < 112.5:
        return "First Quarter"
    if elongation < 157.5:
        return "Waxing Gibbous"
    if elongation < 202.5:
        return "Full Moon"
    if elongation < 247.5:
        return "Waning Gibbous"
    if elongation < 292.5:
        return "Last Quarter"
    return "Waning Crescent"


def illuminated_fraction(elongation_degrees: float, distance_km: float) -> float:
    """Illuminated fraction of the lunar disc.

    Uses the phase angle ``i`` of the Moon:

        tan(i) = R sin(psi) / (Delta - R cos(psi))

    where ``psi`` is the geocentric elongation of the Moon from the Sun,
    ``Delta`` is the Earth-Moon distance and ``R`` is the Earth-Sun distance.
    The illuminated fraction is ``(1 + cos(i)) / 2``.
    """
    psi = math.radians(elongation_degrees % 360.0)
    r = MEAN_SUN_DISTANCE_KM
    delta = max(distance_km, 1.0)

    denominator = delta - r * math.cos(psi)
    if denominator == 0.0:
        return 0.0

    phase_angle = math.atan2(r * math.sin(psi), denominator)
    return (1.0 + math.cos(phase_angle)) / 2.0


def lunar_position(julian: float, lat_deg: float, lon_deg: float) -> LunarPosition:
    """Lunar position, illuminated fraction and phase.

    The Moon's geocentric ecliptic position comes from the complete Meeus
    chapter 47 series (see :func:`moon_ecliptical_position`), which
    reproduces Meeus's own worked example to six decimal places.  The
    illuminated fraction is derived from the geocentric phase angle, not from
    a crude elongation approximation.

    This is a *simplification* in the sense that it does not model nutation
    and libration to full precision; the project does not claim
    ephemeris-grade lunar position.
    """
    longitude, latitude, distance_km = moon_ecliptical_position(julian)

    obliquity = solar_terms(julian)["obliquity"]
    eps = obliquity * _DEG

    # Ecliptic -> equatorial.
    ra = math.atan2(
        math.sin(longitude * _DEG) * math.cos(eps)
        - math.tan(latitude * _DEG) * math.sin(eps),
        math.cos(longitude * _DEG),
    ) * _RAD
    dec = math.asin(
        math.sin(latitude * _DEG) * math.cos(eps)
        + math.cos(latitude * _DEG) * math.sin(eps) * math.sin(longitude * _DEG)
    ) * _RAD

    # Greenwich mean sidereal time -> local hour angle.
    t = (julian - 2451545.0) / 36525.0
    gmst = (
        280.46061837
        + 360.98564736629 * (julian - 2451545.0)
        + 0.000387933 * t * t
        - t**3 / 38710000.0
    ) % 360.0
    hour_angle = (gmst + lon_deg - ra + 360.0) % 360.0

    lat = lat_deg * _DEG
    dec_r = dec * _DEG
    ha = hour_angle * _DEG
    cos_zenith = math.sin(lat) * math.sin(dec_r) + math.cos(lat) * math.cos(dec_r) * math.cos(ha)
    cos_zenith = clamp(cos_zenith, -1.0, 1.0)
    zenith = math.acos(cos_zenith)
    altitude = 90.0 - zenith * _RAD

    sin_zenith = math.sin(zenith)
    if abs(sin_zenith) < 1e-9:
        azimuth = 180.0
    else:
        cos_az = clamp(
            (math.sin(lat) * cos_zenith - math.sin(dec_r)) / (math.cos(lat) * sin_zenith),
            -1.0,
            1.0,
        )
        azimuth = math.acos(cos_az) * _RAD
        if hour_angle > 0.0:
            azimuth = 360.0 - azimuth

    # Geocentric elongation of the Moon from the Sun.
    sun_longitude = solar_terms(julian)["apparent_longitude"]
    elongation = (longitude - sun_longitude) % 360.0
    illuminated = illuminated_fraction(elongation, distance_km)

    return LunarPosition(
        altitude_deg=altitude,
        azimuth_deg=azimuth,
        illuminated_fraction=illuminated,
        phase_name=lunar_phase_name(elongation),
    )
