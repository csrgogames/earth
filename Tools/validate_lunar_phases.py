#!/usr/bin/env python3
"""Validate the lunar implementation against published lunar phase times.

The reference times are the canonical table published by Fred Espenak
(https://astropixels.com/ephemeris/phasescat/phases2001.html), which is
derived from the U.S. Naval Observatory.

For each published phase instant the script computes the geocentric
elongation of the Moon from the Sun and finds the instant at which the
elongation crosses the corresponding angle (0, 90, 180 or 270 degrees) by
bisection.  The difference between the computed instant and the published
instant is the error of the implementation.

Usage
-----
    PYTHONPATH=DataPipeline python Tools/validate_lunar_phases.py
"""

from __future__ import annotations

import argparse
import datetime as dt
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(REPO, "DataPipeline"))

from earthpy import geodesy  # noqa: E402

# Published phase instants (UTC) taken from the Espenak phase catalogue.
PUBLISHED_PHASES = [
    # (iso timestamp, expected elongation crossing in degrees)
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


def elongation_at(when: dt.datetime) -> float:
    """Geocentric elongation of the Moon from the Sun, in degrees."""
    tt = geodesy.julian_day_terrestrial(when)
    longitude, _latitude, _distance = geodesy.moon_ecliptical_position(tt)
    sun_longitude = geodesy.solar_terms(tt)["apparent_longitude"]
    return (longitude - sun_longitude) % 360.0


def signed_error(when: dt.datetime, target: float) -> float:
    """Signed difference between the elongation and the target angle.

    The value is in (-180, 180] and is positive when the elongation has
    already passed the target.
    """
    delta = (elongation_at(when) - target + 180.0) % 360.0 - 180.0
    return delta


def find_crossing(published: dt.datetime, target: float) -> dt.datetime:
    """Find the instant at which the elongation crosses ``target``."""
    # The elongation advances about 12.19 degrees per day, so a +-0.6 day
    # window always brackets the crossing.
    low = published - dt.timedelta(days=0.6)
    high = published + dt.timedelta(days=0.6)

    f_low = signed_error(low, target)
    f_high = signed_error(high, target)

    if f_low > 0.0 or f_high < 0.0:
        # The window does not bracket the crossing; widen it.
        low = published - dt.timedelta(days=2.0)
        high = published + dt.timedelta(days=2.0)
        f_low = signed_error(low, target)
        f_high = signed_error(high, target)
        if f_low > 0.0 or f_high < 0.0:
            raise RuntimeError(
                f"no crossing of {target} deg near {published.isoformat()}"
            )

    for _ in range(60):
        mid = low + (high - low) / 2.0
        f_mid = signed_error(mid, target)
        if f_mid < 0.0:
            low = mid
        else:
            high = mid

    return low + (high - low) / 2.0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--max-error-minutes",
        type=float,
        default=10.0,
        help="fail when any phase is off by more than this many minutes",
    )
    args = parser.parse_args()

    print(f"{'published (UTC)':22s} {'target':>7s} {'computed (UTC)':22s} "
          f"{'error':>10s}")
    print("-" * 66)

    worst = 0.0
    failures = 0

    for stamp, target in PUBLISHED_PHASES:
        published = dt.datetime.fromisoformat(stamp.replace("Z", "+00:00"))
        computed = find_crossing(published, target)
        error_seconds = (computed - published).total_seconds()
        error_minutes = error_seconds / 60.0
        worst = max(worst, abs(error_minutes))

        if abs(error_minutes) > args.max_error_minutes:
            failures += 1

        print(f"{published.strftime('%Y-%m-%d %H:%M:%S'):22s} "
              f"{target:7.0f} "
              f"{computed.strftime('%Y-%m-%d %H:%M:%S'):22s} "
              f"{error_minutes:+9.2f} min")

    print("-" * 66)
    print(f"worst absolute error: {worst:.2f} minutes "
          f"over {len(PUBLISHED_PHASES)} published phase instants")

    if failures:
        print(f"FAIL: {failures} phase instants exceed the "
              f"{args.max_error_minutes:.1f} minute budget", file=sys.stderr)
        return 1

    print("PASS: every published phase instant is reproduced within budget")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
