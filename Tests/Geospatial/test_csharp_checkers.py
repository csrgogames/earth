"""Tests for the static C# checkers in ``Tools``.

There is no C# compiler in the build environment, so these checkers are the
first line of defence against a broken Unity compilation.  A checker that
only ever runs against the real sources can silently degrade into reporting
nothing, so each one is exercised here against sources that are known to be
good and sources that are known to be bad.
"""

from __future__ import annotations

import importlib.util
import json
import pathlib

import pytest

tree_sitter = pytest.importorskip("tree_sitter")
pytest.importorskip("tree_sitter_c_sharp")

REPO_ROOT = pathlib.Path(__file__).resolve().parents[2]
TOOLS = REPO_ROOT / "Tools"


def load_module(name):
    spec = importlib.util.spec_from_file_location(name, TOOLS / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


syntax_checker = load_module("check_csharp_syntax")
member_checker = load_module("check_csharp_members")
using_checker = load_module("check_csharp_usings")
text_checker = load_module("check_csharp")


def parse(module, source):
    parser = module.load_parser()
    assert parser is not None
    return parser.parse(source.encode("utf-8"))


# ----------------------------------------------------------------------
# The tree-sitter syntax checker
# ----------------------------------------------------------------------
def syntax_errors(source):
    tree = parse(syntax_checker, source)
    errors = []
    syntax_checker.collect_errors(tree.root_node, source.encode("utf-8"), errors)
    return tree, errors


def test_the_syntax_checker_accepts_valid_csharp():
    tree, errors = syntax_errors(
        "public static class Sample { public static int Value => 1; }"
    )
    assert not tree.root_node.has_error
    assert errors == []


def test_the_syntax_checker_reports_a_missing_expression():
    tree, errors = syntax_errors(
        "public static class Sample { public static int Value = ; }"
    )
    assert tree.root_node.has_error
    assert errors


# ----------------------------------------------------------------------
# The AST member checker
# ----------------------------------------------------------------------
KNOWN = """
public static class Known
{
    public static int StaticValue => 1;
    public int InstanceMethod() => 2;
}
"""


def member_problems(usage):
    symbols = member_checker.Symbols()
    declaration = parse(member_checker, KNOWN)
    member_checker.collect(symbols, KNOWN.encode("utf-8"), declaration)

    tree = parse(member_checker, usage)
    return member_checker.check_file(symbols, usage.encode("utf-8"), tree)


def test_the_member_checker_accepts_declared_members():
    problems = member_problems(
        """
        public static class Use
        {
            public static int Run()
            {
                Known known = new Known();
                return Known.StaticValue + known.InstanceMethod();
            }
        }
        """
    )
    assert problems == []


@pytest.mark.parametrize(
    "usage,missing",
    [
        ("return Known.Missing;", "Known.Missing"),
        ("Known known = new Known(); return known.Missing();", "known.Missing"),
        ("Known known = null; return known?.Missing() ?? 0;", "known.Missing"),
    ],
)
def test_the_member_checker_reports_undeclared_members(usage, missing):
    problems = member_problems(
        f"""
        public static class Use
        {{
            public static int Run()
            {{
                {usage}
            }}
        }}
        """
    )
    messages = " ".join(message for _, message in problems)
    assert missing in messages


# ----------------------------------------------------------------------
# The using and assembly checker
# ----------------------------------------------------------------------
def used_type_namespaces(source):
    tree = parse(using_checker, source)
    return using_checker.collect_used_types(source.encode("utf-8"), tree)


def test_the_using_checker_records_the_imported_namespaces():
    source = """
    using EARTH.Geospatial;
    using UnityEngine;

    public static class Use { }
    """
    assert using_checker.collect_usings(source.encode("utf-8")) == {
        "EARTH.Geospatial",
        "UnityEngine",
    }


def test_the_using_checker_finds_cross_namespace_uses():
    source = """
    namespace EARTH.Gameplay
    {
        public static class Consumer
        {
            public static External Create() => new External();
        }
    }
    """
    used = used_type_namespaces(source)
    assert used["External"] == {"EARTH.Gameplay"}

    # Without the import the type is not reachable from this namespace.
    assert "EARTH.Geospatial" not in using_checker.collect_usings(
        source.encode("utf-8"))
    assert "EARTH.Geospatial" not in used["External"]


def test_the_using_checker_sees_the_import_that_makes_a_type_reachable():
    source = """
    using EARTH.Geospatial;

    namespace EARTH.Gameplay
    {
        public static class Consumer
        {
            public static External Create() => new External();
        }
    }
    """
    used = used_type_namespaces(source)
    assert "EARTH.Geospatial" in using_checker.collect_usings(
        source.encode("utf-8"))
    assert used["External"] == {"EARTH.Gameplay"}


def test_the_using_checker_reads_the_assembly_definitions(tmp_path, monkeypatch):
    assets = tmp_path / "Assets"
    game = assets / "Gameplay"
    geo = assets / "Geospatial" / "Runtime"
    game.mkdir(parents=True)
    geo.mkdir(parents=True)

    (assets / "Gameplay" / "EARTH.Gameplay.asmdef").write_text(
        json.dumps({"name": "EARTH.Gameplay", "references": []}),
        encoding="utf-8",
    )
    (geo / "EARTH.Geospatial.asmdef").write_text(
        json.dumps({"name": "EARTH.Geospatial", "references": []}),
        encoding="utf-8",
    )

    monkeypatch.setattr(using_checker, "ASSETS", assets)
    monkeypatch.setattr(using_checker, "REPO_ROOT", tmp_path)

    source = game / "Consumer.cs"
    source.write_text("public static class Consumer { }", encoding="utf-8")

    assert using_checker.assembly_for(source) == "EARTH.Gameplay"
    assert using_checker.assembly_references("EARTH.Gameplay") == set()
    assert using_checker.assembly_references("EARTH.Geospatial") == set()


# ----------------------------------------------------------------------
# The textual checker
# ----------------------------------------------------------------------
def test_the_textual_checker_accepts_balanced_code(tmp_path, monkeypatch):
    monkeypatch.setattr(text_checker, "REPO_ROOT", tmp_path)
    path = tmp_path / "Balanced.cs"
    path.write_text("class Balanced { void M() { } }", encoding="utf-8")
    assert text_checker.check_balance(path, path.read_text()) == []


def test_the_textual_checker_reports_unbalanced_code(tmp_path, monkeypatch):
    monkeypatch.setattr(text_checker, "REPO_ROOT", tmp_path)
    path = tmp_path / "Unbalanced.cs"
    path.write_text("class Unbalanced { void M() { }", encoding="utf-8")
    assert text_checker.check_balance(path, path.read_text())
