#!/usr/bin/env python3
"""Parse every C# source file with a real C# grammar.

The build environment has no C# compiler, so a syntax error in the client
would otherwise only surface on the first CI run.  This script parses each
file with the tree-sitter C# grammar and reports every parse error with its
line and column.

The parser catches the syntax errors only.  It does not know the Unity API,
so it cannot tell whether a member exists; ``Tools/check_csharp.py`` covers
that.

Usage::

    pip install tree-sitter tree-sitter-c-sharp
    python Tools/check_csharp_syntax.py
"""

from __future__ import annotations

import pathlib
import sys

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
ASSETS = REPO_ROOT / "Assets"


def load_parser():
    try:
        import tree_sitter
        import tree_sitter_c_sharp
    except ImportError:
        print("the tree-sitter C# grammar is not installed; run "
              "'pip install tree-sitter tree-sitter-c-sharp'", file=sys.stderr)
        return None

    language = tree_sitter.Language(tree_sitter_c_sharp.language())
    return tree_sitter.Parser(language)


def collect_errors(node, source: bytes, errors: list) -> None:
    """Gather the error and the missing nodes of a parse tree."""
    if node.type == "ERROR" or node.is_missing:
        errors.append(node)

    for child in node.children:
        collect_errors(child, source, errors)


def main() -> int:
    parser = load_parser()
    if parser is None:
        return 2

    sources = sorted(ASSETS.rglob("*.cs"))
    if not sources:
        print("no C# sources were found", file=sys.stderr)
        return 1

    problems: list[str] = []

    for path in sources:
        source = path.read_bytes()
        tree = parser.parse(source)

        if not tree.root_node.has_error:
            continue

        errors: list = []
        collect_errors(tree.root_node, source, errors)

        for node in errors:
            row, column = node.start_point
            if node.is_missing:
                problems.append(
                    f"{path.relative_to(REPO_ROOT)}:{row + 1}:{column + 1}: "
                    f"the token '{node.type}' is missing"
                )
            else:
                text = source[node.start_byte:node.end_byte].decode(
                    "utf-8", errors="replace")
                snippet = text if len(text) <= 60 else text[:57] + "..."
                problems.append(
                    f"{path.relative_to(REPO_ROOT)}:{row + 1}:{column + 1}: "
                    f"a syntax error near '{snippet}'"
                )

    if problems:
        print("the C# syntax check found problems:", file=sys.stderr)
        for problem in problems:
            print(f"  - {problem}", file=sys.stderr)
        return 1

    print(f"the C# syntax check passed ({len(sources)} files)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
