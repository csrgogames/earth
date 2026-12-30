#!/usr/bin/env python3
"""A lightweight static check for the C# sources.

The build environment has no C# compiler, so this script catches the
mistakes that a compiler would catch first:

* braces, parentheses and brackets that do not balance,
* a project type that is used but never declared anywhere in the project,
* a `using` directive for a namespace that does not exist.

It is not a substitute for the compiler.  The Unity EditMode and PlayMode
suites in CI are what actually prove that the project builds.  This script
is the cheap first line of defence that runs without an editor.

Usage::

    python Tools/check_csharp.py
"""

from __future__ import annotations

import pathlib
import re
import sys
from typing import Dict, List, Set, Tuple

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
ASSETS = REPO_ROOT / "Assets"

# The framework and Unity types that the project uses.  They are not
# declared in the project, so they are never reported.
FRAMEWORK_TYPES: Set[str] = {
    "Action", "AndroidJavaClass", "AndroidJavaObject", "Application", "Array",
    "BuildFailedException", "BuildPlayerOptions", "BuildReport", "BuildResult",
    "BuildSummary", "BuildTarget", "BuildTargetGroup", "Button", "Camera",
    "Canvas", "CharacterController", "Color", "Color32", "Component",
    "Coroutine", "Debug", "DownloadHandlerFile", "Exception",
    "File", "GameObject", "GraphicsDeviceType", "IEnumerator", "Image",
    "List", "Math", "Mathf", "Material", "Mesh", "MeshCollider",
    "MonoBehaviour", "Object", "ParticleSystem", "Path", "Physics",
    "PlayerPrefs", "PlayerSettings", "QualitySettings", "Quaternion",
    "Random", "RectTransform", "RenderSettings", "Resources",
    "ScriptableObject", "SerializeField", "ShadowResolution", "Slider",
    "Stream", "StringBuilder", "StringComparison", "Texture2D", "Time",
    "Toggle", "Transform", "UnityWebRequest", "UnityWebRequestAsyncOperation",
    "Vector2", "Vector3", "Vector4", "WaitForSeconds",
    "WaitForSecondsRealtime", "ZipArchive", "ZipArchiveEntry",
    "ZipArchiveMode", "SystemInfo",
}

# Project types whose names do not start with a recognisable prefix.
EXTRA_PROJECT_TYPES: Set[str] = {
    "DatasetRecord", "PlayerCharacterController", "ThirdPersonCameraRig",
    "WeatherSample", "QuantizedMeshTile", "Vector3Double", "GeodeticPosition",
    "SolarPosition", "LunarPosition",
}

# The framework namespaces that the project uses.
FRAMEWORK_NAMESPACES: Set[str] = {
    "System", "System.Collections", "System.Collections.Concurrent",
    "System.Collections.Generic", "System.Diagnostics",
    "System.Globalization", "System.IO", "System.IO.Compression",
    "System.Linq", "System.Security.Cryptography", "System.Text",
    "System.Text.RegularExpressions", "System.Threading",
    "System.Threading.Tasks", "UnityEngine", "UnityEngine.UI",
    "UnityEngine.Events", "UnityEngine.EventSystems",
    "UnityEngine.Networking", "UnityEngine.Rendering",
    "UnityEngine.Rendering.Universal", "UnityEditor", "UnityEditor.Build",
    "UnityEditor.Build.Reporting", "UnityEditor.SceneManagement",
    "UnityEngine.SceneManagement", "NUnit.Framework", "UnityEngine.TestTools",
}

DECLARATION = re.compile(
    r"\b(?:public|internal|private|protected)?\s*"
    r"(?:static\s+|sealed\s+|abstract\s+|partial\s+|readonly\s+|ref\s+)*"
    r"(class|struct|interface|enum)\s+([A-Za-z_][A-Za-z0-9_]*)")

NAMESPACE = re.compile(r"^\s*namespace\s+([A-Za-z_][A-Za-z0-9_.]*)", re.M)

TYPE_USE = re.compile(r"\bnew\s+([A-Za-z_][A-Za-z0-9_]*)")
TYPE_CAST = re.compile(r"\(\s*([A-Z][A-Za-z0-9_]*)\s*\)")
GENERIC = re.compile(r"<\s*([A-Z][A-Za-z0-9_]*)\s*[,>]")
INHERIT = re.compile(r":\s*([A-Z][A-Za-z0-9_]*)")
BASE_TYPE = re.compile(r"\bwhere\s+[A-Z][A-Za-z0-9_]*\s*:\s*([A-Z][A-Za-z0-9_]*)")
FIELD = re.compile(
    r"\b(?:private|public|protected|internal)\s+"
    r"(?:static\s+|readonly\s+|const\s+|volatile\s+)*"
    r"([A-Z][A-Za-z0-9_]*)(?:<[^;=]*>)?\s+[A-Za-z_][A-Za-z0-9_]*\s*[=;]")


def strip_code(text: str) -> str:
    """Remove the comments and the string literals from a source file.

    The verbatim, interpolated and raw string forms are removed first,
    because they contain quote characters that the plain form would
    mis-handle and leave the bracket counting unbalanced.
    """
    # Raw string literals: """..."""
    text = re.sub(r'"""(?:.|\n)*?"""', '""', text)
    # Verbatim strings: @"..." with "" as the escape.
    text = re.sub(r'@"(?:[^"]|"")*"', '""', text)
    # Interpolated verbatim strings: $@"..."
    text = re.sub(r'\$@"(?:[^"]|"")*"', '""', text)
    # Plain and interpolated strings: "..." and $"..."
    text = re.sub(r'\$?"(?:\\.|[^"\\\n])*"', '""', text)
    # Character literals.
    text = re.sub(r"'(?:\\.|[^'\\])'", "''", text)
    # Comments.
    text = re.sub(r"/\*.*?\*/", " ", text, flags=re.S)
    text = re.sub(r"//[^\n]*", " ", text)
    return text


MEMBER = re.compile(
    r"\b(?:public|internal|protected)\s+"
    r"(?:static\s+|sealed\s+|abstract\s+|partial\s+|readonly\s+|const\s+|"
    r"virtual\s+|override\s+|async\s+|extern\s+|unsafe\s+|new\s+)*"
    r"(?:[A-Za-z_][A-Za-z0-9_<>,\[\]\.]*\s+)?"
    r"([A-Za-z_][A-Za-z0-9_]*)\s*(?:\(|\{|=>|;|=|,)")

ENUM_MEMBER = re.compile(
    r"^\s*([A-Za-z_][A-Za-z0-9_]*)\s*(?:=|;|,|\{|\}|\r?$)",
    re.M)


def collect_sources() -> List[pathlib.Path]:
    return sorted(ASSETS.rglob("*.cs"))


def collect_members(paths: List[pathlib.Path]) -> Dict[str, Set[str]]:
    """Return the declared members of every declared type."""
    members: Dict[str, Set[str]] = {}

    for path in paths:
        code = strip_code(path.read_text(encoding="utf-8"))

        for match in DECLARATION.finditer(code):
            type_name = match.group(2)
            members.setdefault(type_name, set())

            # The body of the type follows the declaration.
            start = match.end()
            depth = 0
            index = start
            while index < len(code):
                char = code[index]
                if char == "{":
                    depth += 1
                elif char == "}":
                    depth -= 1
                    if depth == 0:
                        break
                index += 1

            body = code[start:index]

            for member in MEMBER.finditer(body):
                members[type_name].add(member.group(1))

            # Enum members and plain fields.
            for member in ENUM_MEMBER.finditer(body):
                members[type_name].add(member.group(1))

    return members


def collect_declarations(paths: List[pathlib.Path]) -> Tuple[Set[str], Set[str]]:
    """Return the declared types and the declared namespaces."""
    declared: Set[str] = set()
    namespaces: Set[str] = set()

    for path in paths:
        raw = path.read_text(encoding="utf-8")
        namespaces.update(NAMESPACE.findall(raw))
        code = strip_code(raw)

        for match in DECLARATION.finditer(code):
            declared.add(match.group(2))

    return declared, namespaces


def check_balance(path: pathlib.Path, code: str) -> List[str]:
    """Check that the braces, the parentheses and the brackets balance."""
    problems: List[str] = []

    pairs = {"}": "{", ")": "(", "]": "["}
    for closer, opener in pairs.items():
        opened = code.count(opener)
        closed = code.count(closer)
        if opened != closed:
            problems.append(
                f"{path.relative_to(REPO_ROOT)}: {opened} '{opener}' and "
                f"{closed} '{closer}' do not balance"
            )

    return problems


def looks_like_project_type(name: str) -> bool:
    """True when a name looks like one of the project's own types."""
    prefixes = ("Earth", "Quantized", "Player", "Third", "Weather", "Local",
                "Vector3", "Solar", "Lunar", "Geodetic", "Dataset")
    return name.startswith(prefixes)


def check_undefined_types(paths: List[pathlib.Path], declared: Set[str]) -> List[str]:
    """Report project-style types that are used but never declared."""
    problems: List[str] = []

    for path in paths:
        code = strip_code(path.read_text(encoding="utf-8"))

        candidates: Set[str] = set()
        for pattern in (TYPE_USE, TYPE_CAST, GENERIC, INHERIT, BASE_TYPE, FIELD):
            for match in pattern.finditer(code):
                candidates.add(match.group(1))

        for candidate in sorted(candidates):
            if candidate in declared:
                continue
            if candidate in FRAMEWORK_TYPES:
                continue
            if candidate in EXTRA_PROJECT_TYPES:
                continue
            if not looks_like_project_type(candidate):
                continue

            problems.append(
                f"{path.relative_to(REPO_ROOT)}: the type '{candidate}' is used "
                f"but never declared"
            )

    return problems


def check_members(paths: List[pathlib.Path],
                  members: Dict[str, Set[str]]) -> List[str]:
    """Report a member that is called on a project type but not declared."""
    problems: List[str] = []

    call = re.compile(r"\b([A-Z][A-Za-z0-9_]*)\.([A-Za-z_][A-Za-z0-9_]*)")

    for path in paths:
        code = strip_code(path.read_text(encoding="utf-8"))

        for match in call.finditer(code):
            type_name = match.group(1)
            member = match.group(2)

            if type_name not in members:
                continue
            if member in members[type_name]:
                continue

            problems.append(
                f"{path.relative_to(REPO_ROOT)}: '{type_name}.{member}' is used "
                f"but '{type_name}' does not declare it"
            )

    return problems


def check_namespaces(paths: List[pathlib.Path], namespaces: Set[str]) -> List[str]:
    """Report a `using` directive for a namespace that does not exist."""
    problems: List[str] = []

    for path in paths:
        code = strip_code(path.read_text(encoding="utf-8"))
        for match in re.finditer(r"^\s*using\s+([A-Za-z_][A-Za-z0-9_.]*)\s*;", code, re.M):
            namespace = match.group(1)
            if namespace in FRAMEWORK_NAMESPACES:
                continue
            if namespace in namespaces:
                continue
            problems.append(
                f"{path.relative_to(REPO_ROOT)}: the namespace '{namespace}' is "
                f"used but never declared"
            )

    return problems


def main() -> int:
    paths = collect_sources()
    if not paths:
        print("no C# sources were found", file=sys.stderr)
        return 1

    declared, namespaces = collect_declarations(paths)
    members = collect_members(paths)

    problems: List[str] = []

    for path in paths:
        code = strip_code(path.read_text(encoding="utf-8"))
        problems.extend(check_balance(path, code))

    problems.extend(check_undefined_types(paths, declared))
    problems.extend(check_members(paths, members))
    problems.extend(check_namespaces(paths, namespaces))

    if problems:
        print("the C# static check found problems:", file=sys.stderr)
        for problem in problems:
            print(f"  - {problem}", file=sys.stderr)
        return 1

    print(f"the C# static check passed ({len(paths)} files, "
          f"{len(declared)} types, {len(namespaces)} namespaces)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
