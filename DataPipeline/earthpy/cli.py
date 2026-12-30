"""Command line interface for the EARTH geospatial pipeline.

Every stage is reproducible from a clean checkout.  Run ``python -m earthpy.cli
--help`` for the list of commands, and see ``Documentation/DATA_SOURCES.md``
for the exact commands used to produce the committed data packs.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from typing import List, Optional, Sequence, Tuple

Rectangle = Tuple[float, float, float, float]


def _parse_rectangle(text: str) -> Rectangle:
    parts = [p.strip() for p in text.split(",")]
    if len(parts) != 4:
        raise argparse.ArgumentTypeError(
            "rectangle must be 'west,south,east,north'"
        )
    try:
        west, south, east, north = (float(p) for p in parts)
    except ValueError as exc:  # pragma: no cover - argparse formats this
        raise argparse.ArgumentTypeError(str(exc)) from exc
    return (west, south, east, north)


def _parse_levels(text: str) -> List[int]:
    levels: List[int] = []
    for chunk in text.split(","):
        chunk = chunk.strip()
        if not chunk:
            continue
        if "-" in chunk:
            low, high = chunk.split("-", 1)
            levels.extend(range(int(low), int(high) + 1))
        else:
            levels.append(int(chunk))
    return levels


# --------------------------------------------------------------------------
# Commands
# --------------------------------------------------------------------------
def cmd_build_base(args: argparse.Namespace) -> int:
    from .base import build_global_base

    result = build_global_base(
        ne_dir=args.natural_earth,
        out_dir=args.output,
        resolution_degrees=args.resolution,
    )
    print(json.dumps(result.to_dict(), indent=2, sort_keys=True))
    return 0


def cmd_build_terrain(args: argparse.Namespace) -> int:
    from .terrain_pack import (
        build_terrain_pack,
        verify_pack_edges,
        write_layer_json,
    )

    result = build_terrain_pack(
        surface_path=args.surface,
        output_directory=args.output,
        max_level=args.max_level,
        grid_size=args.grid_size,
        levels=_parse_levels(args.levels) if args.levels else None,
        region=_parse_rectangle(args.region) if args.region else None,
        source_dataset=args.source_dataset,
        source_resolution=args.source_resolution,
        compress=not args.no_compress,
    )

    write_layer_json(args.output, version=args.version,
                    available_levels=result.levels)

    print(json.dumps(
        {
            "tiles": len(result.tiles),
            "levels": result.levels,
            "minimum_height": result.minimum_height,
            "maximum_height": result.maximum_height,
            "total_bytes": result.total_bytes,
            "output": args.output,
        },
        indent=2,
        sort_keys=True,
    ))

    if args.verify_edges:
        for level in result.levels:
            report = verify_pack_edges(args.output, level)
            print(json.dumps(report, indent=2, sort_keys=True))
            if report["max_difference_metres"] > args.max_edge_difference:
                print(
                    f"ERROR: level {level} edge difference "
                    f"{report['max_difference_metres']} m exceeds "
                    f"{args.max_edge_difference} m",
                    file=sys.stderr,
                )
                return 1
    return 0


def cmd_build_imagery(args: argparse.Namespace) -> int:
    from .imagery_pack import build_imagery_pack

    result = build_imagery_pack(
        raster_path=args.raster,
        output_directory=args.output,
        max_level=args.max_level,
        tile_pixels=args.tile_pixels,
        levels=_parse_levels(args.levels) if args.levels else None,
        region=_parse_rectangle(args.region) if args.region else None,
        source_dataset=args.source_dataset,
        source_resolution=args.source_resolution,
        licence=args.licence,
    )
    print(json.dumps({
        "tiles": len(result.tiles),
        "levels": result.levels,
        "total_bytes": result.total_bytes,
        "output": args.output,
    }, indent=2, sort_keys=True))
    return 0


def cmd_build_hydrology(args: argparse.Namespace) -> int:
    from .hydrology import build_hydrology_pack

    index = build_hydrology_pack(
        rivers_path=args.rivers,
        lakes_path=args.lakes,
        output_directory=args.output,
        max_level=args.max_level,
        levels=_parse_levels(args.levels) if args.levels else None,
        river_limit=args.river_limit,
        lake_limit=args.lake_limit,
        source_dataset=args.source_dataset,
        source_resolution=args.source_resolution,
        licence=args.licence,
        compress=not args.no_compress,
    )
    print(json.dumps({
        "tiles": index["tile_count"],
        "levels": index["levels"],
        "total_bytes": index["total_bytes"],
        "output": args.output,
    }, indent=2, sort_keys=True))
    return 0


def cmd_build_landcover(args: argparse.Namespace) -> int:
    from .landcover_pack import build_landcover_pack

    result = build_landcover_pack(
        natural_earth_dir=args.natural_earth,
        output_directory=args.output,
        resolution_degrees=args.resolution,
    )
    print(json.dumps(result.to_dict(), indent=2, sort_keys=True))
    return 0


def cmd_validate_manifest(args: argparse.Namespace) -> int:
    from .manifest import validate_manifest

    with open(args.manifest, "r", encoding="utf-8") as handle:
        payload = json.load(handle)

    errors = validate_manifest(payload)
    if errors:
        for error in errors:
            print(f"ERROR: {error}", file=sys.stderr)
        return 1

    print(f"OK: {args.manifest} is valid "
          f"({len(payload.get('datasets', []))} datasets)")
    return 0


def cmd_verify_pack(args: argparse.Namespace) -> int:
    from .terrain_pack import verify_pack_edges

    failed = False
    for level in _parse_levels(args.levels):
        report = verify_pack_edges(args.directory, level)
        print(json.dumps(report, indent=2, sort_keys=True))

        if report["max_difference_metres"] > args.max_edge_difference:
            failed = True

        # A level with no tile pairs at all was not verified.  Reporting it
        # as a pass would be a false green, so it is treated as a failure.
        checked = (report["horizontal_pairs_checked"]
                   + report["vertical_pairs_checked"])
        if checked == 0:
            print(f"ERROR: level {level} has no tile pairs to verify; "
                  f"the pack is empty or the level is missing",
                  file=sys.stderr)
            failed = True

    return 1 if failed else 0


# --------------------------------------------------------------------------
# Parser
# --------------------------------------------------------------------------
def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="earthpy",
        description="EARTH geospatial data pipeline.",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    base = sub.add_parser("build-base", help="build the global reference base")
    base.add_argument("--natural-earth", required=True,
                      help="directory holding the Natural Earth shapefiles")
    base.add_argument("--output", required=True)
    base.add_argument("--resolution", type=float, default=0.25,
                      help="base grid resolution in degrees")
    base.set_defaults(func=cmd_build_base)

    terrain = sub.add_parser("build-terrain", help="build a quantized-mesh pack")
    terrain.add_argument("--surface", required=True,
                         help="GeoTIFF of elevation in metres")
    terrain.add_argument("--output", required=True)
    terrain.add_argument("--max-level", type=int, default=4)
    terrain.add_argument("--grid-size", type=int, default=33)
    terrain.add_argument("--levels", default=None,
                         help="explicit level list, e.g. '0,1,2-4'")
    terrain.add_argument("--region", default=None,
                         help="west,south,east,north")
    terrain.add_argument("--source-dataset", default="")
    terrain.add_argument("--source-resolution", default="")
    terrain.add_argument("--version", default="1.0.0")
    terrain.add_argument("--no-compress", action="store_true")
    terrain.add_argument("--verify-edges", action="store_true")
    terrain.add_argument("--max-edge-difference", type=float, default=0.0)
    terrain.set_defaults(func=cmd_build_terrain)

    imagery = sub.add_parser("build-imagery", help="build an imagery pack")
    imagery.add_argument("--raster", required=True)
    imagery.add_argument("--output", required=True)
    imagery.add_argument("--max-level", type=int, default=4)
    imagery.add_argument("--tile-pixels", type=int, default=256)
    imagery.add_argument("--levels", default=None)
    imagery.add_argument("--region", default=None)
    imagery.add_argument("--source-dataset", default="")
    imagery.add_argument("--source-resolution", default="")
    imagery.add_argument("--licence", default="")
    imagery.set_defaults(func=cmd_build_imagery)

    hydrology = sub.add_parser("build-hydrology", help="build a hydrology pack")
    hydrology.add_argument("--rivers", required=True)
    hydrology.add_argument("--lakes", required=True)
    hydrology.add_argument("--output", required=True)
    hydrology.add_argument("--max-level", type=int, default=6)
    hydrology.add_argument("--levels", default=None)
    hydrology.add_argument("--river-limit", type=int, default=None)
    hydrology.add_argument("--lake-limit", type=int, default=None)
    hydrology.add_argument("--source-dataset", default="")
    hydrology.add_argument("--source-resolution", default="")
    hydrology.add_argument("--licence", default="")
    hydrology.add_argument("--no-compress", action="store_true")
    hydrology.set_defaults(func=cmd_build_hydrology)

    landcover = sub.add_parser("build-landcover",
                               help="build a land-cover class pack")
    landcover.add_argument("--natural-earth", required=True,
                           help="directory holding the Natural Earth shapefiles")
    landcover.add_argument("--output", required=True)
    landcover.add_argument("--resolution", type=float, default=0.25)
    landcover.set_defaults(func=cmd_build_landcover)

    manifest = sub.add_parser("validate-manifest",
                               help="validate a data manifest")
    manifest.add_argument("--manifest", required=True)
    manifest.set_defaults(func=cmd_validate_manifest)

    verify = sub.add_parser("verify-pack", help="check pack tile seams")
    verify.add_argument("--directory", required=True)
    verify.add_argument("--levels", default="0-4")
    verify.add_argument("--max-edge-difference", type=float, default=0.0)
    verify.set_defaults(func=cmd_verify_pack)

    return parser


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
