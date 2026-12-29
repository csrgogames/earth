#!/usr/bin/env python3
"""Generate the cross-language golden vectors for the Unity EditMode tests.

The Python pipeline is the reference implementation of the EARTH geodesy
algorithms.  This script writes a JSON file of expected values that the C#
EditMode test suite asserts against, so that the two implementations can
never silently drift apart.

Usage
-----
    PYTHONPATH=DataPipeline python Tools/generate_golden_vectors.py \
        --output Assets/Geospatial/Tests/EditMode/GeospatialGoldenVectors.json

The generated file is committed.  CI regenerates it and fails if the
committed copy differs, which catches an accidental change to the reference
implementation.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(REPO, "DataPipeline"))

from earthpy import geodesy  # noqa: E402
from earthpy.tiling import GeographicTilingScheme, TileId  # noqa: E402

# Locations that exercise the interesting cases: the equator, both poles, the
# antimeridian, high latitude, and a spread of real places.
LOCATIONS = [
    {"name": "Equator/PrimeMeridian", "lat": 0.0, "lon": 0.0, "height": 0.0},
    {"name": "NorthPole", "lat": 90.0, "lon": 0.0, "height": 0.0},
    {"name": "SouthPole", "lat": -90.0, "lon": 0.0, "height": 0.0},
    {"name": "Antimeridian", "lat": 0.0, "lon": 180.0, "height": 0.0},
    {"name": "AntimeridianWest", "lat": 12.5, "lon": -179.5, "height": 0.0},
    {"name": "London", "lat": 51.5074, "lon": -0.1278, "height": 11.0},
    {"name": "Everest", "lat": 27.9881, "lon": 86.9250, "height": 8848.86},
    {"name": "Sydney", "lat": -33.8688, "lon": 151.2093, "height": 58.0},
    {"name": "SaoPaulo", "lat": -23.5505, "lon": -46.6333, "height": 760.0},
    {"name": "LongYearHighLat", "lat": 78.2232, "lon": 15.6469, "height": 100.0},
]


def build() -> dict:
    vectors = {
        "generated_by": "Tools/generate_golden_vectors.py",
        "reference_implementation": "DataPipeline/earthpy/geodesy.py",
        "schema": "earth-golden-vectors/1",
        "tolerances": {
            "ecef_metres": 1e-6,
            "angle_degrees": 1e-6,
            "distance_metres": 1e-3,
            "illuminated_fraction": 1e-6,
            "position_metres": 1e-3,
        },
        "locations": [],
        "distances": [],
        "bearings": [],
        "destinations": [],
        "solar": [],
        "lunar": [],
        "tiling": [],
        "julian_days": [],
    }

    # --- Geodetic <-> ECEF and the local tangent frame -------------------
    for entry in LOCATIONS:
        lat = entry["lat"]
        lon = entry["lon"]
        height = entry["height"]

        ecef = geodesy.geodetic_to_ecef(lat, lon, height)
        back = geodesy.ecef_to_geodetic(*ecef)

        frame = geodesy.LocalTangentFrame(lat, lon, height)
        # A point 1000 m north and 500 m east of the origin.
        local = (500.0, 1000.0, 0.0)
        local_ecef = frame.local_to_ecef(*local)
        round_trip = frame.local_to_geodetic(*local)

        vectors["locations"].append(
            {
                "name": entry["name"],
                "latitude": lat,
                "longitude": lon,
                "height": height,
                "ecef": list(ecef),
                "ecef_round_trip": list(back),
                "enu_offset": list(local),
                "enu_ecef": list(local_ecef),
                "enu_round_trip": list(round_trip),
            }
        )

    # --- Distance, bearing and destination -------------------------------
    for i, a in enumerate(LOCATIONS):
        for b in LOCATIONS[i + 1:]:
            vectors["distances"].append(
                {
                    "from": a["name"],
                    "to": b["name"],
                    "metres": geodesy.haversine_distance(
                        a["lat"], a["lon"], b["lat"], b["lon"]
                    ),
                }
            )
            vectors["bearings"].append(
                {
                    "from": a["name"],
                    "to": b["name"],
                    "degrees": geodesy.initial_bearing(
                        a["lat"], a["lon"], b["lat"], b["lon"]
                    ),
                }
            )

    for a in LOCATIONS:
        for bearing, distance in ((0.0, 1000.0), (90.0, 5000.0), (215.0, 25000.0)):
            destination = geodesy.destination_point(
                a["lat"], a["lon"], bearing, distance
            )
            vectors["destinations"].append(
                {
                    "from": a["name"],
                    "bearing_degrees": bearing,
                    "distance_metres": distance,
                    "latitude": destination[0],
                    "longitude": destination[1],
                }
            )

    # --- Solar and lunar positions ---------------------------------------
    instants = [
        ("2023-10-14T06:00:00Z", "OctoberNewMoon"),
        ("2023-11-18T09:00:00Z", "NovemberFullMoon"),
        ("2023-12-22T03:00:00Z", "DecemberSolstice"),
        ("2024-01-01T12:00:00Z", "MidnightEpoch2024"),
        ("2024-03-20T03:06:00Z", "MarchEquinox"),
        ("2024-06-21T20:51:00Z", "JuneSolstice"),
        ("2024-06-21T12:00:00Z", "JuneSolsticeNoonUTC"),
    ]

    for stamp, label in instants:
        when = dt.datetime.fromisoformat(stamp.replace("Z", "+00:00"))
        julian_ut = geodesy.julian_day_from_datetime(when)
        julian_tt = geodesy.julian_day_terrestrial(when)
        vectors["julian_days"].append(
            {
                "label": label,
                "iso": stamp,
                "julian_day": julian_ut,
                "julian_day_terrestrial": julian_tt,
            }
        )

        for entry in LOCATIONS:
            # The solar algorithm is driven by Universal Time; the lunar
            # series in Meeus chapter 47 is defined in Terrestrial Time.
            solar = geodesy.solar_position(julian_ut, entry["lat"], entry["lon"])
            lunar = geodesy.lunar_position(julian_tt, entry["lat"], entry["lon"])
            vectors["solar"].append(
                {
                    "label": label,
                    "location": entry["name"],
                    "altitude_degrees": solar.altitude_deg,
                    "azimuth_degrees": solar.azimuth_deg,
                    "declination_degrees": solar.declination_deg,
                    "hour_angle_degrees": solar.hour_angle_deg,
                    "equation_of_time_minutes": solar.equation_of_time_minutes,
                    "is_up": solar.is_up,
                }
            )
            vectors["lunar"].append(
                {
                    "label": label,
                    "location": entry["name"],
                    "altitude_degrees": lunar.altitude_deg,
                    "azimuth_degrees": lunar.azimuth_deg,
                    "illuminated_fraction": lunar.illuminated_fraction,
                    "phase_name": lunar.phase_name,
                }
            )

    # --- Tiling scheme ----------------------------------------------------
    for level in range(0, 6):
        for x in range(GeographicTilingScheme.number_of_x_tiles_at_level(level)):
            for y in range(GeographicTilingScheme.number_of_y_tiles_at_level(level)):
                tile = TileId(level, x, y)
                rectangle = GeographicTilingScheme.rectangle(tile)
                vectors["tiling"].append(
                    {
                        "level": level,
                        "x": x,
                        "y": y,
                        "west": rectangle[0],
                        "south": rectangle[1],
                        "east": rectangle[2],
                        "north": rectangle[3],
                    }
                )

    for entry in LOCATIONS:
        for level in (0, 3, 6, 9):
            tile = GeographicTilingScheme.tile_for_point(
                entry["lat"], entry["lon"], level
            )
            vectors["tiling"].append(
                {
                    "label": f"point:{entry['name']}:level{level}",
                    "level": level,
                    "x": tile.x,
                    "y": tile.y,
                }
            )

    return vectors


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--output",
        default=os.path.join(
            REPO, "Assets", "Geospatial", "Tests", "EditMode",
            "GeospatialGoldenVectors.json",
        ),
    )
    parser.add_argument(
        "--check",
        action="store_true",
        help="exit non-zero when the committed file differs from the generated one",
    )
    args = parser.parse_args()

    vectors = build()
    payload = json.dumps(vectors, indent=2, sort_keys=True) + "\n"

    if args.check:
        if not os.path.exists(args.output):
            print(f"missing golden vector file: {args.output}", file=sys.stderr)
            return 1
        with open(args.output, encoding="utf-8") as handle:
            existing = handle.read()
        if existing != payload:
            print(
                "golden vectors are out of date; run "
                "Tools/generate_golden_vectors.py and commit the result",
                file=sys.stderr,
            )
            return 1
        print(f"OK: {args.output} matches the reference implementation")
        return 0

    os.makedirs(os.path.dirname(args.output), exist_ok=True)
    with open(args.output, "w", encoding="utf-8") as handle:
        handle.write(payload)
    print(f"wrote {args.output}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
