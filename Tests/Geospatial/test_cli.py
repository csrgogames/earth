"""Tests for the pipeline command line interface.

The CLI is the documented way to rebuild the packs, so every command must
actually call the function it claims to call with the arguments it claims
to accept.  A keyword mismatch in the CLI is invisible until somebody
tries to rebuild the data, which is exactly the wrong moment to find it.
"""

from __future__ import annotations

import ast
import importlib
import inspect
import json
import os
import textwrap

import pytest

from earthpy import cli


# ----------------------------------------------------------------------
# The parser
# ----------------------------------------------------------------------
MINIMUM_ARGUMENTS = {
    "build-base": ["--natural-earth", "ne", "--output", "out"],
    "build-terrain": ["--surface", "s.tif", "--output", "out"],
    "build-imagery": ["--raster", "r.tif", "--output", "out"],
    "build-hydrology": ["--rivers", "r.shp", "--lakes", "l.shp",
                        "--output", "out"],
    "build-landcover": ["--natural-earth", "ne", "--output", "out"],
    "validate-manifest": ["--manifest", "m.json"],
    "verify-pack": ["--directory", "pack"],
}


@pytest.mark.parametrize("command", sorted(MINIMUM_ARGUMENTS))
def test_every_command_parses_and_has_a_handler(command):
    parser = cli.build_parser()
    args = parser.parse_args([command] + MINIMUM_ARGUMENTS[command])
    assert callable(args.func), f"{command} has no handler"


# ----------------------------------------------------------------------
# The handler signatures
# ----------------------------------------------------------------------
COMMANDS = [
    ("build-base", "earthpy.base", "build_global_base"),
    ("build-terrain", "earthpy.terrain_pack", "build_terrain_pack"),
    ("build-imagery", "earthpy.imagery_pack", "build_imagery_pack"),
    ("build-hydrology", "earthpy.hydrology", "build_hydrology_pack"),
    ("build-landcover", "earthpy.landcover_pack", "build_landcover_pack"),
]


@pytest.mark.parametrize("command,module,function", COMMANDS)
def test_the_cli_only_passes_arguments_the_function_accepts(command, module,
                                                            function):
    """Every keyword the CLI uses must exist on the function it calls.

    The handler is parsed and the keyword arguments of the call to the
    target function are extracted, so a mismatched name is caught here
    rather than at the first real rebuild.
    """
    target = getattr(importlib.import_module(module), function)
    accepted = set(inspect.signature(target).parameters)

    handler = getattr(cli, f"cmd_{command.replace('-', '_')}")
    source = textwrap.dedent(inspect.getsource(handler))
    tree = ast.parse(source)

    used = set()
    found = False
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue

        name = _called_name(node.func)
        if name != function:
            continue

        found = True
        for keyword in node.keywords:
            used.add(keyword.arg)

    assert found, f"{command} does not call {function}"
    unknown = sorted(name for name in used if name not in accepted)
    assert not unknown, (
        f"{command} passes {unknown} to {function}, which accepts "
        f"{sorted(accepted)}"
    )


def _called_name(node):
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute):
        return node.attr
    return ""


# ----------------------------------------------------------------------
# The behaviour
# ----------------------------------------------------------------------
def test_validate_manifest_accepts_the_committed_manifest():
    repo_root = os.path.dirname(os.path.dirname(os.path.dirname(
        os.path.abspath(__file__))))
    manifest_path = os.path.join(repo_root, "data", "manifest.json")

    if not os.path.isfile(manifest_path):
        pytest.skip("the dataset manifest is missing")

    assert cli.main(["validate-manifest", "--manifest", manifest_path]) == 0


def test_validate_manifest_rejects_an_incomplete_manifest(tmp_path):
    path = tmp_path / "bad.json"
    path.write_text(json.dumps({"datasets": [{"name": "no state"}]}),
                    encoding="utf-8")

    assert cli.main(["validate-manifest", "--manifest", str(path)]) == 1


def test_verify_pack_fails_when_there_is_nothing_to_verify(tmp_path):
    """An empty or missing pack must fail rather than silently pass."""
    assert cli.main(["verify-pack", "--directory", str(tmp_path),
                     "--levels", "0"]) == 1


def test_verify_pack_accepts_the_shipped_terrain_pack():
    repo_root = os.path.dirname(os.path.dirname(os.path.dirname(
        os.path.abspath(__file__))))
    pack = os.path.join(repo_root, "data", "pack", "terrain")

    if not os.path.isdir(pack):
        pytest.skip("the terrain pack has not been built")

    assert cli.main(["verify-pack", "--directory", pack, "--levels", "0-2",
                     "--max-edge-difference", "0.0"]) == 0
