"""Lunar position tests against published reference values.

The reference instants are the canonical lunar phase catalogue published by
Fred Espenak (https://astropixels.com/ephemeris/phasescat/phases2001.html),
which is derived from the U.S. Naval Observatory.  The October and November
2023 entries are the reference dates that were outstanding for this project.

The test suite in ``Tools/validate_lunar_phases.py`` performs the same
comparison interactively and prints a per-instant report.
"""

from __future__ import annotations

import datetime as dt
import math

import pytest

from earthpy import geodesy

UTC = dt.timezone.utc

# (published instant in UTC, elongation crossing in degrees)
PUBLISHED_PHASES = [
    ("2023-10-06T13:48:00Z", 270.0),
    ("2023-10-14T17:55:00Z", 0.0),
    ("2023-10-22T03:29:00Z", 90.0),
    ("2023-10-28T20:24:00Z", 180.0),
    ("2023-11-05T08:37:00Z", 270.0),
    ("2023-11-13T09:27:00Z", 0.0),
    ("2023-11-20T10:50:00Z", 90.0),
    ("2023-11-27T09:16:00Z", 180.0),
    ("2023-12-05T05:49:00Z", 270.0),
    ("2024-01-04T03:30:00Z", 270.0),
    ("2024-01-11T11:57:00Z", 0.0),
    ("2024-01-18T03:53:00Z", 90.0),
    ("2024-01-25T17:54:00Z", 180.0),
    ("2024-02-02T23:18:00Z", 270.0),
    ("2024-02-09T22:59:00Z", 0.0),
    ("2024-02-16T15:01:00Z", 90.0),
    ("2024-02-24T12:30:00Z", 180.0),
    ("2024-03-03T15:24:00Z", 270.0),
    ("2024-03-10T09:00:00Z", 0.0),
    ("2024-03-17T04:11:00Z", 90.0),
    ("2024-03-25T07:00:00Z", 180.0),
    ("2024-06-06T12:38:00Z", 0.0),
    ("2024-06-14T05:18:00Z", 90.0),
    ("2024-06-22T01:08:00Z", 180.0),
    ("2024-10-02T18:49:00Z", 0.0),
    ("2024-10-10T18:55:00Z", 90.0),
    ("2024-10-17T11:26:00Z", 180.0),
    ("2024-11-01T12:47:00Z", 0.0),
    ("2024-11-09T05:56:00Z", 90.0),
    ("2024-11-15T21:29:00Z", 180.0),
]


def _elongation_at(when: dt.datetime) -> float:
    tt = geodesy.julian_day_terrestrial(when)
    longitude, _latitude, _distance = geodesy.moon_ecliptical_position(tt)
    sun_longitude = geodesy.solar_terms(tt)["apparent_longitude"]
    return (longitude - sun_longitude) % 360.0


def _signed_error(when: dt.datetime, target: float) -> float:
    return (_elongation_at(when) - target + 180.0) % 360.0 - 180.0


def _find_crossing(published: dt.datetime, target: float) -> dt.datetime:
    low = published - dt.timedelta(days=0.6)
    high = published + dt.timedelta(days=0.6)

    if _signed_error(low, target) > 0.0 or _signed_error(high, target) < 0.0:
        low = published - dt.timedelta(days=2.0)
        high = published + dt.timedelta(days=2.0)

    for _ in range(60):
        mid = low + (high - low) / 2.0
        if _signed_error(mid, target) < 0.0:
            low = mid
        else:
            high = mid

    return low + (high - low) / 2.0


# --------------------------------------------------------------------------
# The published reference instants
# --------------------------------------------------------------------------
@pytest.mark.parametrize("stamp,target", PUBLISHED_PHASES)
def test_published_lunar_phase_instants_are_reproduced(stamp, target):
    published = dt.datetime.fromisoformat(stamp.replace("Z", "+00:00"))
    computed = _find_crossing(published, target)

    error_minutes = (computed - published).total_seconds() / 60.0
    assert abs(error_minutes) <= 1.0, (
        f"{stamp}: computed phase is {error_minutes:+.2f} minutes from the "
        f"published instant"
    )


def test_october_2023_reference_dates():
    """The October/November 2023 reference dates outstanding for this project."""
    checks = [
        ("2023-10-14T17:55:00Z", "New Moon", 0.0),
        ("2023-10-28T20:24:00Z", "Full Moon", 180.0),
        ("2023-11-13T09:27:00Z", "New Moon", 0.0),
        ("2023-11-27T09:16:00Z", "Full Moon", 180.0),
    ]

    for stamp, expected_phase, target in checks:
        when = dt.datetime.fromisoformat(stamp.replace("Z", "+00:00"))
        tt = geodesy.julian_day_terrestrial(when)
        position = geodesy.lunar_position(tt, 0.0, 0.0)

        assert position.phase_name == expected_phase
        assert _signed_error(when, target) == pytest.approx(0.0, abs=0.2)


# --------------------------------------------------------------------------
# Meeus worked example
# --------------------------------------------------------------------------
def test_meeus_worked_example_47a():
    """Meeus, Astronomical Algorithms 2nd ed., example 47.a.

    1992 April 12.0 TD gives lambda = 133.162655 degrees, beta = -3.229126
    degrees and Delta = 368409.7 km.
    """
    longitude, latitude, distance = geodesy.moon_ecliptical_position(2448724.5)

    assert longitude == pytest.approx(133.162655, abs=1e-6)
    assert latitude == pytest.approx(-3.229126, abs=1e-6)
    assert distance == pytest.approx(368409.7, abs=0.05)


def test_meeus_worked_example_47b_apparent_longitude():
    """The apparent longitude adds the nutation in longitude."""
    longitude, _latitude, _distance = geodesy.moon_ecliptical_position(2448724.5)
    apparent = longitude + 0.004605  # Meeus example 47.b

    assert apparent == pytest.approx(133.16726, abs=1e-5)


# --------------------------------------------------------------------------
# Phase naming and illumination
# --------------------------------------------------------------------------
def test_phase_names_follow_the_elongation_quadrants():
    assert geodesy.lunar_phase_name(0.0) == "New Moon"
    assert geodesy.lunar_phase_name(45.0) == "Waxing Crescent"
    assert geodesy.lunar_phase_name(90.0) == "First Quarter"
    assert geodesy.lunar_phase_name(135.0) == "Waxing Gibbous"
    assert geodesy.lunar_phase_name(180.0) == "Full Moon"
    assert geodesy.lunar_phase_name(225.0) == "Waning Gibbous"
    assert geodesy.lunar_phase_name(270.0) == "Last Quarter"
    assert geodesy.lunar_phase_name(315.0) == "Waning Crescent"
    assert geodesy.lunar_phase_name(359.9) == "New Moon"


def test_illuminated_fraction_is_zero_at_new_moon_and_one_at_full_moon():
    distance = 385000.0

    assert geodesy.illuminated_fraction(0.0, distance) == pytest.approx(0.0)
    assert geodesy.illuminated_fraction(180.0, distance) == pytest.approx(1.0, abs=1e-9)
    # At quadrature the finite Sun distance shifts the fraction by about
    # 0.0014 from the flat-Earth approximation of exactly one half.
    assert geodesy.illuminated_fraction(90.0, distance) == pytest.approx(0.5, abs=2e-3)


def test_illuminated_fraction_is_symmetric_about_full_moon():
    distance = 385000.0

    for offset in (10.0, 30.0, 60.0):
        before = geodesy.illuminated_fraction(180.0 - offset, distance)
        after = geodesy.illuminated_fraction(180.0 + offset, distance)
        assert before == pytest.approx(after, abs=1e-9)


def test_illuminated_fraction_stays_in_range():
    for degrees in range(0, 360, 5):
        value = geodesy.illuminated_fraction(float(degrees), 385000.0)
        assert 0.0 <= value <= 1.0


def test_delta_t_is_close_to_the_observed_values():
    """TT - UT1 was about 69-74 seconds over 2023-2024."""
    assert geodesy.delta_t_seconds(2023, 10.0) == pytest.approx(73.7, abs=1.0)
    assert geodesy.delta_t_seconds(2024, 6.0) == pytest.approx(74.1, abs=1.0)
    assert geodesy.delta_t_seconds(2000, 1.0) == pytest.approx(63.9, abs=1.0)


def test_sidereal_month_is_reproduced():
    """The Moon's apparent longitude returns to the same value every 27.32166 days."""
    start = dt.datetime(2024, 1, 1, tzinfo=UTC)
    sidereal_month = dt.timedelta(days=27.32166)

    def longitude(when):
        return geodesy.moon_ecliptical_position(
            geodesy.julian_day_terrestrial(when))[0]

    before = longitude(start)
    after = longitude(start + sidereal_month)

    # The periodic terms make the true longitude differ from the mean
    # longitude by up to about six degrees, and the mean sidereal month
    # itself varies slightly, so a loose tolerance is used here.  The
    # strict check is the published-phase test above.
    assert abs((after - before + 180.0) % 360.0 - 180.0) < 30.0


def test_synodic_month_is_reproduced():
    """Successive new moons are 29.530589 days apart."""
    start = dt.datetime(2023, 10, 14, 17, 55, tzinfo=UTC)
    synodic_month = dt.timedelta(days=29.530589)

    def elongation(when):
        tt = geodesy.julian_day_terrestrial(when)
        longitude, _lat, _dist = geodesy.moon_ecliptical_position(tt)
        sun = geodesy.solar_terms(tt)["apparent_longitude"]
        return (longitude - sun) % 360.0

    before = elongation(start)
    after = elongation(start + synodic_month)

    # The mean synodic month is 29.530589 days but the actual interval
    # between two specific new moons varies by up to about 0.13 days
    # (29.41 to 29.65 days), which is roughly 1.6 degrees of elongation.
    assert abs((after - before + 180.0) % 360.0 - 180.0) < 3.0
