"""Geodesy and tiling correctness tests.

These cover the coordinate-conversion requirements listed in the EARTH
acceptance criteria: round-trip conversion, known reference points on
multiple continents, the equator, both poles, the antimeridian and high
latitudes, plus solar position used for the day/night terminator.
"""

from __future__ import annotations

import math

import pytest

from earthpy.geodesy import (
    LocalTangentFrame,
    initial_bearing,
    WGS84_ECCENTRICITY_SQUARED,
    WGS84_SEMI_MAJOR_AXIS,
    WGS84_SEMI_MINOR_AXIS,
    destination_point,
    ecef_to_geodetic,
    geodetic_to_ecef,
    haversine_distance,
    julian_day,
    lunar_position,
    solar_position,
    wrap_longitude,
)
from earthpy.tiling import GeographicTilingScheme, TileId


# --------------------------------------------------------------------------
# Known reference positions
# --------------------------------------------------------------------------
KNOWN_POSITIONS = [
    # (name, lat, lon, note)
    ("Null Island", 0.0, 0.0),
    ("Eiffel Tower", 48.858370, 2.294481),
    ("Mt Everest", 27.988100, 86.925000),
    ("Grand Canyon", 36.106960, -112.112940),
    ("Amazon mouth", -0.050000, -50.000000),
    ("Congo basin", 0.500000, 22.000000),
    ("Sahara", 23.000000, 12.000000),
    ("Antarctic pole", -89.999000, 0.000000),
    ("North pole", 89.999000, 0.000000),
    ("Kiribati antimeridian", 1.000000, 179.999000),
    ("Fiji antimeridian", -17.000000, -179.999000),
    ("Svalbard", 78.000000, 15.000000),
]


@pytest.mark.parametrize("name,lat,lon", KNOWN_POSITIONS)
def test_geodetic_ecef_round_trip(name, lat, lon):
    """lat/lon -> ECEF -> lat/lon must return the original position."""
    for height in (0.0, 250.0, 8848.86, -11000.0):
        x, y, z = geodetic_to_ecef(lat, lon, height)
        lat2, lon2, h2 = ecef_to_geodetic(x, y, z)
        assert lat2 == pytest.approx(lat, abs=1e-9), f"{name}: latitude"
        assert lon2 == pytest.approx(lon, abs=1e-9), f"{name}: longitude"
        assert h2 == pytest.approx(height, abs=1e-3), f"{name}: height"


def test_ecef_cardinal_reference_points():
    """The ECEF transform must match the analytic WGS84 values."""
    x, y, z = geodetic_to_ecef(0.0, 0.0, 0.0)
    assert x == pytest.approx(WGS84_SEMI_MAJOR_AXIS, abs=1e-6)
    assert y == pytest.approx(0.0, abs=1e-6)
    assert z == pytest.approx(0.0, abs=1e-6)

    x, y, z = geodetic_to_ecef(0.0, 90.0, 0.0)
    assert x == pytest.approx(0.0, abs=1e-6)
    assert y == pytest.approx(WGS84_SEMI_MAJOR_AXIS, abs=1e-6)

    x, y, z = geodetic_to_ecef(90.0, 0.0, 0.0)
    assert z == pytest.approx(WGS84_SEMI_MINOR_AXIS, abs=1e-6)

    x, y, z = geodetic_to_ecef(-90.0, 0.0, 0.0)
    assert z == pytest.approx(-WGS84_SEMI_MINOR_AXIS, abs=1e-6)


def test_ecef_radius_matches_ellipsoid():
    """The geocentric radius at a latitude must match the analytic value.

    For the WGS84 ellipsoid the geocentric radius is
    ``a * sqrt((1 - e^2 (2 - e^2) sin^2(phi)) / (1 - e^2 sin^2(phi)))``,
    which reduces to ``a`` at the equator and ``b`` at the poles.
    """
    e2 = WGS84_ECCENTRICITY_SQUARED
    for lat in (0.0, 30.0, 45.0, 60.0, -45.0):
        x, y, z = geodetic_to_ecef(lat, 12.0, 0.0)
        s = math.sin(math.radians(lat))
        expected = WGS84_SEMI_MAJOR_AXIS * math.sqrt(
            (1.0 - e2 * (2.0 - e2) * s * s) / (1.0 - e2 * s * s)
        )
        assert math.sqrt(x * x + y * y + z * z) == pytest.approx(expected, abs=1e-6)

    # Sanity: the radius at the equator is the semi-major axis and at the
    # pole it is the semi-minor axis.
    x, y, z = geodetic_to_ecef(0.0, 0.0, 0.0)
    assert math.sqrt(x * x + y * y + z * z) == pytest.approx(WGS84_SEMI_MAJOR_AXIS, abs=1e-6)
    x, y, z = geodetic_to_ecef(90.0, 0.0, 0.0)
    assert math.sqrt(x * x + y * y + z * z) == pytest.approx(WGS84_SEMI_MINOR_AXIS, abs=1e-6)


def test_ecef_geodetic_poles_do_not_divide_by_zero():
    """Exactly at a pole the longitude is undefined but must not crash."""
    lat, lon, h = ecef_to_geodetic(0.0, 0.0, WGS84_SEMI_MINOR_AXIS)
    assert lat == pytest.approx(90.0, abs=1e-9)
    assert h == pytest.approx(0.0, abs=1e-6)
    assert math.isfinite(lon)


# --------------------------------------------------------------------------
# Local tangent frame
# --------------------------------------------------------------------------
def test_local_frame_axes_at_origin():
    """East/North/Up must align with the expected directions at (0, 0)."""
    frame = LocalTangentFrame(0.0, 0.0, 0.0)

    # 0.0001 deg of longitude at the equator is a displacement due east.
    delta = 0.0001
    expected_east = math.radians(delta) * WGS84_SEMI_MAJOR_AXIS
    e, n, u = frame.geodetic_to_local(0.0, delta, 0.0)
    assert e == pytest.approx(expected_east, rel=1e-9)
    assert n == pytest.approx(0.0, abs=1e-6)
    # The tangential point sits slightly below the tangent plane because the
    # ellipsoid curves away; the offset is d^2 / 2R ~ 1e-5 m here.
    assert u == pytest.approx(0.0, abs=1e-4)

    # 0.0001 deg of latitude is a displacement due north.
    expected_north = (
        math.radians(delta) * WGS84_SEMI_MAJOR_AXIS * (1.0 - WGS84_ECCENTRICITY_SQUARED)
    )
    e, n, u = frame.geodetic_to_local(delta, 0.0, 0.0)
    assert n == pytest.approx(expected_north, rel=1e-9)
    assert e == pytest.approx(0.0, abs=1e-6)
    assert u == pytest.approx(0.0, abs=1e-4)

    # 1000 m of ellipsoidal height is a displacement straight up.
    e, n, u = frame.geodetic_to_local(0.0, 0.0, 1000.0)
    assert u == pytest.approx(1000.0, abs=1e-6)
    assert e == pytest.approx(0.0, abs=1e-6)
    assert n == pytest.approx(0.0, abs=1e-6)


def test_local_frame_rotation_is_orthonormal_and_right_handed():
    """The ENU rotation matrix must be orthonormal with determinant +1."""
    for lat, lon in ((45.0, 30.0), (-33.9, 151.2), (78.2, 15.6), (-12.0, -77.0)):
        frame = LocalTangentFrame(lat, lon, 0.0)
        (e, n, u) = frame.rotation
        for row in (e, n, u):
            assert sum(c * c for c in row) == pytest.approx(1.0, abs=1e-12)
        # East x North = Up
        cross = (
            e[1] * n[2] - e[2] * n[1],
            e[2] * n[0] - e[0] * n[2],
            e[0] * n[1] - e[1] * n[0],
        )
        assert cross == pytest.approx(u, abs=1e-12)


def test_local_frame_round_trip():
    """Geodetic -> local -> geodetic must be lossless."""
    frame = LocalTangentFrame(48.858370, 2.294481, 35.0)
    for lat, lon, h in (
        (48.858370, 2.294481, 35.0),
        (48.859000, 2.295000, 36.0),
        (45.000000, 2.300000, 0.0),
        (51.500000, -0.120000, 12.0),
    ):
        e, n, u = frame.geodetic_to_local(lat, lon, h)
        lat2, lon2, h2 = frame.local_to_geodetic(e, n, u)
        assert lat2 == pytest.approx(lat, abs=1e-10)
        assert lon2 == pytest.approx(lon, abs=1e-10)
        assert h2 == pytest.approx(h, abs=1e-6)


def test_local_frame_is_local_not_global():
    """A small longitude step must map to the correct local east distance.

    At 45 deg latitude a degree of longitude is cos(45) times shorter than a
    degree of latitude; the local frame must reflect that.
    """
    frame = LocalTangentFrame(45.0, 45.0, 0.0)
    delta = 0.008985
    # The local east scale is N(lat) * cos(lat), where N is the prime
    # vertical radius of curvature.
    prime_vertical = WGS84_SEMI_MAJOR_AXIS / math.sqrt(
        1.0 - WGS84_ECCENTRICITY_SQUARED * math.sin(math.radians(45.0)) ** 2
    )
    expected_east = (
        math.radians(delta) * prime_vertical * math.cos(math.radians(45.0))
    )
    e, n, u = frame.geodetic_to_local(45.0, 45.0 + delta, 0.0)
    assert e == pytest.approx(expected_east, rel=1e-7)
    assert n == pytest.approx(0.0, abs=1.0)
    assert u == pytest.approx(0.0, abs=1.0)


# --------------------------------------------------------------------------
# Longitude wrapping / antimeridian
# --------------------------------------------------------------------------
def test_wrap_longitude():
    assert wrap_longitude(0.0) == pytest.approx(0.0)
    assert wrap_longitude(180.0) == pytest.approx(-180.0)
    assert wrap_longitude(-180.0) == pytest.approx(-180.0)
    assert wrap_longitude(190.0) == pytest.approx(-170.0)
    assert wrap_longitude(-190.0) == pytest.approx(170.0)
    assert wrap_longitude(540.0) == pytest.approx(-180.0)


def test_antimeridian_crossing_preserves_distance():
    """A short step across the antimeridian must be ~100 km, not ~40000 km."""
    d = haversine_distance(0.0, 179.99, 0.0, -179.99)
    assert d == pytest.approx(2224.0, rel=0.05)


def test_destination_point_round_trip():
    """Travelling out and back along the same great circle must return home.

    The reverse bearing along a great circle is *not* ``forward + 180``, so
    the test uses :func:`initial_bearing` to find it.
    """
    lat, lon = destination_point(10.0, 20.0, 45.0, 5000.0)
    back_bearing = initial_bearing(lat, lon, 10.0, 20.0)
    back_lat, back_lon = destination_point(lat, lon, back_bearing, 5000.0)
    assert back_lat == pytest.approx(10.0, abs=1e-9)
    assert back_lon == pytest.approx(20.0, abs=1e-9)


def test_initial_bearing_is_cardinal():
    assert initial_bearing(0.0, 0.0, 1.0, 0.0) == pytest.approx(0.0, abs=1e-6)
    assert initial_bearing(0.0, 0.0, 0.0, 1.0) == pytest.approx(90.0, abs=1e-6)
    assert initial_bearing(0.0, 0.0, -1.0, 0.0) == pytest.approx(180.0, abs=1e-6)
    assert initial_bearing(0.0, 0.0, 0.0, -1.0) % 360.0 == pytest.approx(270.0, abs=1e-6)


# --------------------------------------------------------------------------
# Solar position
# --------------------------------------------------------------------------
def test_solar_position_equator_at_equinox_noon():
    """At the equator on the March equinox the Sun culminates near 90 deg.

    At exactly 12:00 UTC the Sun is about 7.5 minutes behind the meridian
    because of the equation of time, so the altitude is a little below 90.
    """
    jd = julian_day(2000, 3, 20) + 0.5  # 12:00 UTC
    sun = solar_position(jd, 0.0, 0.0)
    assert sun.altitude_deg == pytest.approx(88.2, abs=1.0)
    assert sun.declination_deg == pytest.approx(0.0, abs=0.6)


def test_solar_position_midnight_sun_above_arctic_circle():
    """Tromso has continuous daylight around the June solstice.

    Local midnight at 18.956 deg E is approximately 22:44 UTC.
    """
    jd = julian_day(2020, 6, 21) + (22.0 + 44.0 / 60.0) / 24.0
    sun = solar_position(jd, 69.6496, 18.9560)
    assert sun.altitude_deg > 0.0, "sun must be above the horizon at local midnight"
    assert sun.altitude_deg == pytest.approx(3.0, abs=2.0)


def test_solar_position_polar_night_below_horizon():
    """Longyearbyen has polar night in December."""
    jd = julian_day(2020, 12, 21) + 0.5  # 12:00 UTC
    sun = solar_position(jd, 78.2232, 15.6469)
    assert sun.altitude_deg < 0.0


def test_solar_position_antimeridian_is_continuous():
    """Solar altitude must not jump when crossing the antimeridian."""
    jd = julian_day(2021, 6, 21) + 0.5
    a = solar_position(jd, 0.0, 179.999)
    b = solar_position(jd, 0.0, -179.999)
    assert a.altitude_deg == pytest.approx(b.altitude_deg, abs=0.01)


def test_solar_position_equator_noon_is_highest_of_the_day():
    """The culmination altitude must be the daily maximum at the equator."""
    jd = julian_day(2021, 3, 20)
    samples = [(solar_position(jd + h / 1440.0, 0.0, 0.0).altitude_deg, h) for h in range(1440)]
    peak, minute = max(samples)
    # The culmination altitude is 90 deg minus the (near zero) declination.
    assert peak == pytest.approx(90.0, abs=0.5)
    # Solar noon at Greenwich occurs about 7.5 minutes after 12:00 UTC on the
    # March equinox because of the equation of time.
    assert 690 <= minute <= 750


def test_lunar_position_reports_illuminated_fraction():
    """Known new and full moons must reproduce the correct illuminated fraction."""
    full_moon = lunar_position(julian_day(2024, 1, 25) + 17.9 / 24.0, 51.4779, -0.0015)
    assert 0.0 <= full_moon.illuminated_fraction <= 1.0
    assert full_moon.illuminated_fraction > 0.99

    new_moon = lunar_position(julian_day(2024, 1, 11) + 11.95 / 24.0, 51.4779, -0.0015)
    assert new_moon.illuminated_fraction < 0.01


def test_lunar_illumination_follows_the_synodic_month():
    """The illuminated fraction must oscillate with a ~29.5 day period."""
    values = []
    for day in range(0, 30):
        jd = julian_day(2024, 1, 8) + day
        values.append(lunar_position(jd, 0.0, 0.0).illuminated_fraction)
    assert min(values) < 0.05
    assert max(values) > 0.95
    # A full lunation contains exactly one interior minimum and one interior
    # maximum.
    minima = sum(1 for i in range(1, len(values) - 1)
                 if values[i] < values[i - 1] and values[i] <= values[i + 1])
    maxima = sum(1 for i in range(1, len(values) - 1)
                 if values[i] > values[i - 1] and values[i] >= values[i + 1])
    assert minima == 1
    assert maxima == 1


# --------------------------------------------------------------------------
# Tiling scheme
# --------------------------------------------------------------------------
def test_level_zero_tiles_cover_the_globe():
    assert GeographicTilingScheme.number_of_x_tiles_at_level(0) == 2
    assert GeographicTilingScheme.number_of_y_tiles_at_level(0) == 1
    west, south, east, north = GeographicTilingScheme.rectangle(TileId(0, 0, 0))
    assert (west, south, east, north) == (-180.0, -90.0, 0.0, 90.0)
    west, south, east, north = GeographicTilingScheme.rectangle(TileId(0, 1, 0))
    assert (west, south, east, north) == (0.0, -90.0, 180.0, 90.0)


def test_tile_counts_double_per_level():
    assert GeographicTilingScheme.tile_count_at_level(0) == 2
    assert GeographicTilingScheme.tile_count_at_level(1) == 8
    assert GeographicTilingScheme.tile_count_at_level(5) == 2048
    assert GeographicTilingScheme.tile_count_at_level(10) == 2 * 1024 * 1024


def test_tile_for_point():
    assert GeographicTilingScheme.tile_for_point(0.0, -180.0, 0) == TileId(0, 0, 0)
    assert GeographicTilingScheme.tile_for_point(0.0, 10.0, 0) == TileId(0, 1, 0)
    tile = GeographicTilingScheme.tile_for_point(45.0, 0.0, 1)
    assert tile == TileId(1, 2, 1)
    assert GeographicTilingScheme.rectangle(tile) == (0.0, 0.0, 90.0, 90.0)


def test_antimeridian_tiles_are_contiguous():
    """The last and first column of a level must meet exactly at +/-180."""
    level = 4
    last_x = GeographicTilingScheme.number_of_x_tiles_at_level(level) - 1
    east_edge = GeographicTilingScheme.rectangle(TileId(level, last_x, 0))[2]
    assert east_edge == pytest.approx(180.0, abs=1e-9)
    tile = GeographicTilingScheme.tile_for_point(0.0, 179.99, level)
    assert tile.x == last_x


def test_pole_tiles():
    """Both poles must be addressable and land in the top/bottom row."""
    north = GeographicTilingScheme.tile_for_point(89.999, 0.0, 3)
    assert north.y == GeographicTilingScheme.number_of_y_tiles_at_level(3) - 1
    south = GeographicTilingScheme.tile_for_point(-89.999, 0.0, 3)
    assert south.y == 0


def test_parent_and_children_are_consistent():
    tile = TileId(5, 37, 21)
    assert tile.parent == TileId(4, 18, 10)
    for child in tile.children:
        assert child.parent == tile
        assert child.is_ancestor_of(tile) is False
    assert tile.parent.is_ancestor_of(tile)


def test_covering_tiles_span_the_requested_box():
    tiles = GeographicTilingScheme.covering_tiles(-10.0, -10.0, 10.0, 10.0, 3)
    assert tiles
    for tile in tiles:
        west, south, east, north = GeographicTilingScheme.rectangle(tile)
        assert east > -10.0 and west < 10.0
        assert north > -10.0 and south < 10.0


def test_tile_hash_seed_is_stable_and_distinct():
    assert TileId(3, 4, 5).hash_seed == TileId(3, 4, 5).hash_seed
    assert TileId(3, 4, 5).hash_seed != TileId(3, 4, 6).hash_seed
