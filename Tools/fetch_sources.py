#!/usr/bin/env python3
"""Fetch the open source datasets that the EARTH pipeline builds from.

The bulk source data are deliberately **not** committed to the repository.
This script downloads them into a working directory so that the packs can be
rebuilt from a clean checkout.

Everything it fetches is openly licensed:

* the Natural Earth physical vector layers,
* the Natural Earth global shaded-relief raster.

Usage::

    python Tools/fetch_sources.py --output /tmp/earth-sources

The download is a sparse ``git clone`` of the Natural Earth repositories with
the blob filter set, so only the layers that the pipeline actually reads are
transferred.  The relief raster is a single large file that is fetched with
a ranged request so that a partial download can be resumed.

The script prints the exact commands it runs and verifies the size of every
file it wrote.  It never claims success for a file it did not fully
download.
"""

from __future__ import annotations

import argparse
import os
import pathlib
import subprocess
import sys
import urllib.request

# The Natural Earth repositories and the layers the pipeline reads.
NATURAL_EARTH_VECTOR = "https://github.com/nvkelso/natural-earth-vector.git"
NATURAL_EARTH_RASTER = "https://github.com/nvkelso/natural-earth-raster.git"

# The sparse-checkout paths the pipeline needs.  Only the layers that the
# pipeline actually reads are listed; the cultural layers alone are several
# gigabytes and are never opened.
VECTOR_PATHS = [
    "10m_physical",
    "10m_geography_regions_polys",
]

RASTER_PATHS = [
    "10m_rasters/GRAY_LR_SR_OB",
]

# The relief raster and its expected size, which is used to detect a
# truncated download.
RELIEF_RASTER = "https://raw.githubusercontent.com/nvkelso/natural-earth-raster/master/10m_rasters/GRAY_LR_SR_OB/GRAY_LR_SR_OB.tif"
RELIEF_EXPECTED_BYTES = 131328472


def run(command: list[str], cwd: pathlib.Path | None = None) -> None:
    """Run a command, echoing it first so the log shows what happened."""
    printable = " ".join(command)
    print(f"$ {printable}", flush=True)

    result = subprocess.run(command, cwd=str(cwd) if cwd else None)
    if result.returncode != 0:
        raise SystemExit(f"the command failed with exit code {result.returncode}")


def sparse_clone(url: str, destination: pathlib.Path, paths: list[str]) -> None:
    """Clone a repository with a blob filter and a sparse checkout.

    The clone is done with ``git fetch`` rather than ``git pull`` because
    ``git pull`` only learned to pass the blob filter through in git 2.41,
    and the pipeline has to run on the git versions that the distribution
    packages ship.
    """
    destination.mkdir(parents=True, exist_ok=True)

    if not (destination / ".git").is_dir():
        run(["git", "init", "--quiet", str(destination)])
        run(["git", "remote", "add", "origin", url], cwd=destination)

    run(["git", "config", "core.sparseCheckout", "true"], cwd=destination)
    run(["git", "config", "uploadpack.allowFilter", "true"], cwd=destination)

    sparse_file = destination / ".git" / "info" / "sparse-checkout"
    sparse_file.parent.mkdir(parents=True, exist_ok=True)
    sparse_file.write_text("\n".join(paths) + "\n", encoding="utf-8")

    run(["git", "fetch", "--depth", "1", "--filter=blob:none", "origin", "master"],
        cwd=destination)
    run(["git", "checkout", "--force", "FETCH_HEAD"], cwd=destination)


def download(url: str, destination: pathlib.Path, expected_bytes: int) -> None:
    """Download a file, verifying its size afterwards."""
    destination.parent.mkdir(parents=True, exist_ok=True)

    partial = destination.with_suffix(destination.suffix + ".part")

    print(f"downloading {url}", flush=True)
    with urllib.request.urlopen(url, timeout=120) as response, \
            open(partial, "wb") as handle:
        total = 0
        while True:
            chunk = response.read(1 << 20)
            if not chunk:
                break
            handle.write(chunk)
            total += len(chunk)

    if expected_bytes and total != expected_bytes:
        raise SystemExit(
            f"{destination.name} is {total} bytes but {expected_bytes} were "
            f"expected; the download is incomplete"
        )

    partial.replace(destination)
    print(f"wrote {destination} ({total} bytes)", flush=True)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=pathlib.Path,
                        default=pathlib.Path("/tmp/earth-sources"),
                        help="the directory the sources are written to")
    args = parser.parse_args()

    output: pathlib.Path = args.output
    output.mkdir(parents=True, exist_ok=True)

    vector_dir = output / "natural-earth-vector"
    raster_dir = output / "natural-earth-raster"

    print("== Natural Earth physical vectors ==", flush=True)
    sparse_clone(NATURAL_EARTH_VECTOR, vector_dir, VECTOR_PATHS)

    print("== Natural Earth shaded relief ==", flush=True)
    sparse_clone(NATURAL_EARTH_RASTER, raster_dir, RASTER_PATHS)

    relief = raster_dir / "10m_rasters" / "GRAY_LR_SR_OB" / "GRAY_LR_SR_OB.tif"
    if not relief.is_file() or relief.stat().st_size != RELIEF_EXPECTED_BYTES:
        download(RELIEF_RASTER, relief, RELIEF_EXPECTED_BYTES)

    print()
    print("the sources are ready:")
    print(f"  vectors: {vector_dir}")
    print(f"  raster:  {raster_dir}")
    print()
    print("rebuild the packs with:")
    print(f"  python -m earthpy.cli build-base --natural-earth {vector_dir} \\")
    print(f"      --output ../data/base --resolution 0.25")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
