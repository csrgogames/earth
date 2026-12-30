#!/usr/bin/env python3
"""Stage the offline data packs for the Unity application.

The Unity project does not commit the packs: they are staged into
``Assets/StreamingAssets/earthdata.zip`` before a build.  The archive is
written deterministically so that an unchanged input produces an identical
archive, which keeps the build reproducible.

Usage::

    python Tools/stage_unity_data.py [--output <path>] [--check]

``--check`` verifies that the existing archive matches the inputs and exits
non-zero when it does not; it is used by CI to catch a forgotten stage.
"""

from __future__ import annotations

import argparse
import hashlib
import pathlib
import sys
import zipfile

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
PACK_ROOT = REPO_ROOT / "data" / "pack"
DEFAULT_OUTPUT = REPO_ROOT / "Assets" / "StreamingAssets" / "earthdata.zip"

# The folders that are packed, and the folder name they get inside the
# archive.
PACK_FOLDERS = ("terrain", "imagery", "hydrology", "landcover")

# A fixed timestamp keeps the archive reproducible.  The value is the
# earliest date the ZIP format can represent.
FIXED_TIMESTAMP = (1980, 1, 1, 0, 0, 0)

# The metadata files that travel with the packs so that the runtime can
# show the provenance of the data it is displaying.
EXTRA_FILES = ("manifest.json",)


def collect_files() -> list[tuple[pathlib.Path, str]]:
    """Return the (source path, archive name) pairs that go into the archive."""
    entries: list[tuple[pathlib.Path, str]] = []

    for folder in PACK_FOLDERS:
        base = PACK_ROOT / folder
        if not base.is_dir():
            print(f"warning: the {folder} pack is missing", file=sys.stderr)
            continue

        for path in sorted(base.rglob("*")):
            if not path.is_file():
                continue
            relative = path.relative_to(PACK_ROOT).as_posix()
            entries.append((path, relative))

    manifest = PACK_ROOT.parent / "manifest.json"
    if manifest.is_file():
        entries.append((manifest, "manifest.json"))

    return entries


def build_archive(output: pathlib.Path) -> str:
    entries = collect_files()
    if not entries:
        raise SystemExit("there is nothing to stage: no pack files were found")

    output.parent.mkdir(parents=True, exist_ok=True)

    with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_DEFLATED,
                         compresslevel=9) as archive:
        for source, name in entries:
            info = zipfile.ZipInfo(name, date_time=FIXED_TIMESTAMP)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            archive.writestr(info, source.read_bytes())

    return hashlib.sha256(output.read_bytes()).hexdigest()


def archive_digest(output: pathlib.Path) -> str:
    return hashlib.sha256(output.read_bytes()).hexdigest()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=pathlib.Path, default=DEFAULT_OUTPUT,
                        help="the archive to write")
    parser.add_argument("--check", action="store_true",
                        help="verify that the archive is up to date")
    args = parser.parse_args()

    output: pathlib.Path = args.output

    if args.check:
        if not output.is_file():
            print(f"the archive {output} does not exist", file=sys.stderr)
            return 1

        before = archive_digest(output)
        build_archive(output)
        after = archive_digest(output)

        if before != after:
            print("the staged archive is out of date; re-run the staging step",
                  file=sys.stderr)
            return 1

        print(f"the staged archive is up to date ({after})")
        return 0

    digest = build_archive(output)
    size = output.stat().st_size
    print(f"staged {output} ({size} bytes, sha256 {digest})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
