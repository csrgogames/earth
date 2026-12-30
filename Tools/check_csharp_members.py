#!/usr/bin/env python3
"""Check the member accesses on the project's own types.

The build environment has no C# compiler.  This script builds a symbol
table of the project's types from the tree-sitter C# grammar and checks
every member access against it:

* ``EarthGeodetic.SemiMajorAxis`` must be a static member of ``EarthGeodetic``,
* ``_origin.ToGeodetic(...)`` must be a member of the type of ``_origin``.

Members that are inherited from a base type count as declared, and the
members of the Unity base classes are treated as declared too, because the
grammar does not know the Unity API.

The check is deliberately conservative: it only reports an access when it
is confident about the type of the target.  It is a safety net, not a
replacement for the compiler.

Usage::

    pip install tree-sitter tree-sitter-c-sharp
    python Tools/check_csharp_members.py
"""

from __future__ import annotations

import pathlib
import sys
from typing import Dict, List, Optional, Set, Tuple

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
ASSETS = REPO_ROOT / "Assets"

# The Unity and framework base types whose members the grammar cannot know.
# The members that every type has, through object, ValueType or Enum.
UNIVERSAL_MEMBERS: Set[str] = {
    "ToString", "Equals", "GetHashCode", "GetType", "HasFlag", "CompareTo",
    "Parse", "TryParse", "GetValues", "GetNames", "GetName",
}

EXTERNAL_BASES: Set[str] = {
    "MonoBehaviour", "ScriptableObject", "Behaviour", "Component", "Object",
    "Button", "Camera", "Image", "Text", "Slider", "Toggle", "Material",
    "Mesh", "Texture2D", "GameObject", "Transform", "ParticleSystem",
    "CharacterController", "MeshCollider", "UnityWebRequest", "Stream",
    "MemoryStream", "GZipStream", "ZipArchive", "SHA256", "Exception",
    "AndroidJavaObject", "AndroidJavaClass", "GameObject[]",
}

# The members of the Unity base classes that the project uses.  Listing
# them keeps the check quiet without hiding a genuine typo.
EXTERNAL_MEMBERS: Set[str] = {
    "transform", "gameObject", "name", "GetComponent", "AddComponent",
    "FindFirstObjectByType", "FindObjectOfType", "StartCoroutine",
    "StopCoroutine", "DontDestroyOnLoad", "Destroy", "SetActive",
    "enabled", "tag", "position", "rotation", "localPosition", "localRotation",
    "eulerAngles", "transformPoint", "InverseTransformPoint",
    "forward", "right", "up", "parent", "childCount", "GetChild",
    "SendMessage", "CompareTag", "SetActive", "GetComponentsInChildren",
    "GetComponentInChildren", "TryGetComponent", "layer",
}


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


class Symbols:
    """The members and the base types of the project's own types."""

    def __init__(self) -> None:
        self.members: Dict[str, Set[str]] = {}
        self.bases: Dict[str, str] = {}

    def add_type(self, name: str) -> None:
        self.members.setdefault(name, set())

    def add_member(self, type_name: str, member: str) -> None:
        self.members.setdefault(type_name, set()).add(member)

    def has_member(self, type_name: str, member: str, seen: Optional[Set[str]] = None) -> bool:
        if seen is None:
            seen = set()
        if type_name in seen:
            return False
        seen.add(type_name)

        if member in self.members.get(type_name, set()):
            return True

        if member in UNIVERSAL_MEMBERS:
            return True

        base = self.bases.get(type_name)
        if base is None:
            return False

        if base in EXTERNAL_BASES:
            # The Unity and framework base classes have members the grammar
            # does not know; only the ones the project actually uses are
            # allowed through.
            return member in EXTERNAL_MEMBERS or member in UNIVERSAL_MEMBERS

        return self.has_member(base, member, seen)


def text_of(source: bytes, node) -> str:
    return source[node.start_byte:node.end_byte].decode("utf-8", errors="replace")


def collect(symbols: Symbols, source: bytes, tree) -> None:
    """Walk the parse tree and record the types and their members."""
    stack = list(tree.root_node.children)

    while stack:
        node = stack.pop()

        if node.type in ("class_declaration", "struct_declaration",
                          "interface_declaration", "enum_declaration",
                          "record_declaration"):
            name_node = node.child_by_field_name("name")
            if name_node is None:
                continue

            type_name = text_of(source, name_node)
            symbols.add_type(type_name)

            base_node = node.child_by_field_name("bases")
            if base_node is None:
                for child in node.children:
                    if child.type == "base_list":
                        base_node = child
                        break

            if base_node is not None:
                base_text = text_of(source, base_node).lstrip(":").strip()
                if base_text:
                    first = base_text.split(",")[0].strip()
                    first = first.split("<")[0].strip()
                    first = first.split(".")[-1].strip()
                    if first:
                        symbols.bases.setdefault(type_name, first)

            body = node.child_by_field_name("body")
            if body is not None:
                collect_members(symbols, source, body, type_name)

        stack.extend(node.children)


def collect_members(symbols: Symbols, source: bytes, body, type_name: str) -> None:
    """Record every member declaration of a type."""
    stack = list(body.children)

    while stack:
        node = stack.pop()

        if node.type in ("method_declaration", "constructor_declaration",
                          "indexer_declaration", "operator_declaration",
                          "conversion_operator_declaration",
                          "event_declaration"):
            name_node = node.child_by_field_name("name")
            if name_node is not None:
                symbols.add_member(type_name, text_of(source, name_node))

        elif node.type == "property_declaration":
            # A property is "Type Name { ... }"; the name is the identifier
            # that follows the type.
            name_node = node.child_by_field_name("name")
            if name_node is None:
                seen_type = False
                for child in node.children:
                    if not child.is_named:
                        continue
                    if child.type in ("modifier", "attribute_list"):
                        continue
                    if not seen_type:
                        seen_type = True
                        continue
                    if child.type == "identifier":
                        symbols.add_member(type_name, text_of(source, child))
                        break
            else:
                symbols.add_member(type_name, text_of(source, name_node))

        elif node.type in ("field_declaration", "event_field_declaration"):
            # A field is "Type name = value;" and the name lives on the
            # variable declarator.
            for child in node.children:
                if child.type != "variable_declaration":
                    continue
                for declarator in child.children:
                    if declarator.type != "variable_declarator":
                        continue
                    declarator_name = declarator.child_by_field_name("name")
                    if declarator_name is not None:
                        symbols.add_member(type_name,
                                           text_of(source, declarator_name))

        elif node.type == "enum_member_declaration":
            name_node = node.child_by_field_name("name")
            if name_node is not None:
                symbols.add_member(type_name, text_of(source, name_node))

        stack.extend(node.children)


def variable_types(source: bytes, tree) -> Dict[str, Set[str]]:
    """Map the names of the locals, the parameters and the fields to types.

    Only the declarations with an explicit type are recorded; the ones that
    rely on ``var`` or on a target-typed ``new`` are left out, because the
    grammar cannot infer them reliably.
    """
    result: Dict[str, Set[str]] = {}

    stack = list(tree.root_node.children)

    while stack:
        node = stack.pop()

        if node.type == "variable_declaration":
            type_node = node.child_by_field_name("type")
            if type_node is not None:
                type_text = clean_type(text_of(source, type_node))
                for child in node.children:
                    if child.type != "variable_declarator":
                        continue
                    name_node = child.child_by_field_name("name")
                    if name_node is not None:
                        result.setdefault(text_of(source, name_node),
                                          set()).add(type_text)

        elif node.type == "parameter":
            # A simple parameter is "Type name"; a generic or an array
            # parameter has more children, and those are skipped.
            named = [child for child in node.children if child.is_named]
            if len(named) == 2 and named[0].type == "identifier":
                result.setdefault(text_of(source, named[1]),
                                  set()).add(
                                      clean_type(text_of(source, named[0])))

        stack.extend(node.children)

    return result


def clean_type(text: str) -> str:
    """Reduce a declared type to its bare name."""
    text = text.replace("?", "").strip()
    if text.endswith("[]"):
        text = text[:-2].strip()
    text = text.split("<")[0].strip()
    text = text.split(".")[-1].strip()
    return text


def access_parts(source: bytes, node):
    """Return the object and the member of a member access.

    The grammar has no field for the object, so the named children are
    used positionally: the first is the object and the last is the member.
    """
    named = [child for child in node.children if child.is_named]
    if len(named) < 2:
        return None, None

    return named[-2], named[-1]


def check_access(symbols: Symbols, variables: Dict[str, Set[str]],
                 target: str, member: str, row: int,
                 problems: List[Tuple[int, str]]) -> None:
    """Check one member access against the symbol table."""
    # A static access: Type.Member.
    if target in symbols.members:
        if not symbols.has_member(target, member):
            problems.append(
                (row, f"'{target}.{member}' is used but '{target}' does "
                      f"not declare it")
            )
        return

    # An instance access: variable.Member.
    if target not in variables:
        return

    candidates = variables[target]
    if len(candidates) != 1:
        # The name is used with more than one type in this file, so the
        # check cannot be sure which one the access refers to.
        return

    type_name = next(iter(candidates))
    if type_name in symbols.members:
        if not symbols.has_member(type_name, member):
            problems.append(
                (row, f"'{target}.{member}' is used but '{type_name}' does "
                      f"not declare it")
            )


def check_file(symbols: Symbols, source: bytes, tree) -> List[Tuple[int, str]]:
    """Check the member accesses of one file."""
    problems: List[Tuple[int, str]] = []

    variables = variable_types(source, tree)

    stack = list(tree.root_node.children)

    while stack:
        node = stack.pop()

        if node.type == "conditional_access_expression":
            # "a?.B" is a conditional access; the member is on the
            # invocation that follows it.
            named = [child for child in node.children if child.is_named]
            if len(named) >= 2 and named[0].type == "identifier":
                target = text_of(source, named[0])
                inner = named[-1]
                member_node = inner.child_by_field_name("name")
                if member_node is None:
                    for child in inner.children:
                        if child.type == "member_binding_expression":
                            for binding in child.children:
                                if binding.type == "identifier":
                                    member_node = binding
                                    break
                        elif child.type == "identifier":
                            member_node = child
                            break
                if member_node is not None:
                    check_access(symbols, variables, target,
                                 text_of(source, member_node),
                                 node.start_point[0] + 1, problems)

        elif node.type == "member_access_expression":
            object_node, name_node = access_parts(source, node)

            if object_node is not None and name_node is not None:
                check_access(symbols, variables, text_of(source, object_node),
                             text_of(source, name_node),
                             node.start_point[0] + 1, problems)

        stack.extend(node.children)

    return problems


def main() -> int:
    parser = load_parser()
    if parser is None:
        return 2

    sources = sorted(ASSETS.rglob("*.cs"))
    if not sources:
        print("no C# sources were found", file=sys.stderr)
        return 1

    symbols = Symbols()

    parsed = []
    for path in sources:
        source = path.read_bytes()
        tree = parser.parse(source)
        parsed.append((path, source, tree))
        collect(symbols, source, tree)

    problems: List[str] = []

    for path, source, tree in parsed:
        for row, problem in check_file(symbols, source, tree):
            problems.append(f"{path.relative_to(REPO_ROOT)}:{row}: {problem}")

    if problems:
        print("the C# member check found problems:", file=sys.stderr)
        for problem in sorted(set(problems)):
            print(f"  - {problem}", file=sys.stderr)
        return 1

    print(f"the C# member check passed ({len(sources)} files, "
          f"{len(symbols.members)} types)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
