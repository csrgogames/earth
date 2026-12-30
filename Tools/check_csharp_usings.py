#!/usr/bin/env python3
"""Check the using directives and the assembly references.

Two mistakes account for a large share of the compilation errors in a
project that is split into several assemblies:

* a type is used by its simple name but the namespace that declares it is
  not imported,
* a type is used but the assembly that declares it is not referenced by
  the assembly definition of the file.

The check works out the namespace of every project type, the assembly that
holds it, and the assembly that holds every file, then compares them with
the ``using`` directives and the assembly definitions.

Usage::

    pip install tree-sitter tree-sitter-c-sharp
    python Tools/check_csharp_usings.py
"""

from __future__ import annotations

import json
import pathlib
import re
import sys
from typing import Dict, List, Optional, Set, Tuple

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


def text_of(source: bytes, node) -> str:
    return source[node.start_byte:node.end_byte].decode("utf-8", errors="replace")


TYPE_DECLARATION = ("class_declaration", "struct_declaration",
                     "interface_declaration", "enum_declaration",
                     "record_declaration", "delegate_declaration")


def enclosing_namespace(node, source: bytes) -> str:
    """The namespace a node is declared in."""
    parts: List[str] = []
    current = node.parent

    while current is not None:
        if current.type in ("namespace_declaration",
                            "file_scoped_namespace_declaration"):
            name = current.child_by_field_name("name")
            if name is not None:
                parts.insert(0, text_of(source, name))
        current = current.parent

    return ".".join(parts)


def collect_types(source: bytes, tree) -> List[Tuple[str, str]]:
    """Return the (name, namespace) pairs of the declared types."""
    result: List[Tuple[str, str]] = []

    stack = list(tree.root_node.children)

    while stack:
        node = stack.pop()

        if node.type in TYPE_DECLARATION:
            name_node = node.child_by_field_name("name")
            if name_node is not None:
                result.append((text_of(source, name_node),
                               enclosing_namespace(node, source)))

        stack.extend(node.children)

    return result


def collect_usings(source: bytes) -> Set[str]:
    """The namespaces that the file imports."""
    result: Set[str] = set()

    for match in re.finditer(rb"^\s*using\s+([A-Za-z_][A-Za-z0-9_.]*)\s*;",
                             source, re.M):
        result.add(match.group(1).decode("utf-8"))

    return result


def collect_used_types(source: bytes, tree) -> Dict[str, Set[str]]:
    """The simple type names the file uses, with the namespaces they are
    used in."""
    result: Dict[str, Set[str]] = {}

    stack = list(tree.root_node.children)

    while stack:
        node = stack.pop()

        if node.type == "identifier" and node.parent is not None \
                and node.parent.type == "qualified_name":
            # The identifier is one part of a qualified name; the
            # qualification already resolves the namespace.
            stack.extend(node.children)
            continue

        if node.type in ("object_creation_expression", "cast_expression",
                          "generic_name", "identifier"):
            text = text_of(source, node)
            namespace = enclosing_namespace(node, source)

            # The string literals are not type references.
            text = re.sub(r'"(?:\\.|[^"\\])*"', '""', text)

            for match in re.finditer(r"\b([A-Z][A-Za-z0-9_]*)\b", text):
                start = match.start()
                # A name that follows a dot is part of a qualified name, and
                # the qualification already resolves the namespace.
                if start > 0 and text[start - 1] == ".":
                    continue
                result.setdefault(match.group(1), set()).add(namespace)

        stack.extend(node.children)

    return result


def assembly_for(path: pathlib.Path) -> Optional[str]:
    """The name of the assembly that a file belongs to."""
    current = path.parent

    while current != REPO_ROOT and current != current.parent:
        for candidate in current.glob("*.asmdef"):
            try:
                data = json.loads(candidate.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                continue
            name = data.get("name")
            if name:
                return name
        current = current.parent

    return None


def assembly_references(name: str) -> Set[str]:
    """The assemblies that an assembly definition references."""
    for candidate in ASSETS.rglob("*.asmdef"):
        try:
            data = json.loads(candidate.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue
        if data.get("name") == name:
            return set(data.get("references", []))
    return set()


def main() -> int:
    parser = load_parser()
    if parser is None:
        return 2

    sources = sorted(ASSETS.rglob("*.cs"))
    if not sources:
        print("no C# sources were found", file=sys.stderr)
        return 1

    # The namespace and the assembly of every project type.
    type_namespace: Dict[str, str] = {}
    type_assembly: Dict[str, str] = {}

    parsed = []
    for path in sources:
        source = path.read_bytes()
        tree = parser.parse(source)
        parsed.append((path, source, tree))

        assembly = assembly_for(path)

        for name, namespace in collect_types(source, tree):
            type_namespace.setdefault(name, namespace)
            if assembly:
                type_assembly.setdefault(name, assembly)

    problems: List[str] = []

    for path, source, tree in parsed:
        assembly = assembly_for(path)
        if assembly is None:
            continue

        usings = collect_usings(source)
        used_types = collect_used_types(source, tree)

        for used in sorted(used_types):
            namespace = type_namespace.get(used)
            if namespace is None:
                continue

            # The type is reachable when it is used in its own namespace or
            # when that namespace is imported.
            reachable = namespace in usings or namespace in used_types[used]
            if reachable:
                continue

            problems.append(
                f"{path.relative_to(REPO_ROOT)}: the type '{used}' is in the "
                f"namespace '{namespace}', which is not imported"
            )

        references = assembly_references(assembly)
        for used in sorted(used_types):
            other = type_assembly.get(used)
            if other is None or other == assembly:
                continue
            if other in references:
                continue

            problems.append(
                f"{path.relative_to(REPO_ROOT)}: the assembly '{assembly}' uses "
                f"'{used}' from the assembly '{other}', which it does not reference"
            )

    if problems:
        print("the C# using and assembly check found problems:", file=sys.stderr)
        for problem in problems:
            print(f"  - {problem}", file=sys.stderr)
        return 1

    print(f"the C# using and assembly check passed ({len(sources)} files)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
