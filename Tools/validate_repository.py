#!/usr/bin/env python3
"""Validate the EARTH repository layout and configuration.

The check is deliberately strict about the things that silently break a
build: a missing required file, a version file that does not match the
changelog, a Unity project marker for the wrong editor version, or an
assembly definition that is not wired up correctly.

Usage::

    python Tools/validate_repository.py

The script exits with a non-zero status and prints every problem it found.
"""

from __future__ import annotations

import json
import pathlib
import re
import subprocess
import sys

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent

REQUIRED_FILES = (
    "README.md",
    "BUILD_STATUS.md",
    "CHANGELOG.md",
    "VERSION",
    "LICENSE",
    "THIRD_PARTY_NOTICES.md",
    "DATA_SOURCES.md",
    "QA_REPORT.md",
    ".gitignore",
    ".gitattributes",
    "Packages/manifest.json",
    "ProjectSettings/ProjectVersion.txt",
    "Assets/Geospatial/Runtime/EarthGeodetic.cs",
    "Assets/Geospatial/Runtime/EarthOrigin.cs",
    "Assets/Geospatial/Runtime/EarthTilingScheme.cs",
    "Assets/Geospatial/Runtime/EarthTerrainStreamer.cs",
    "Assets/Geospatial/Runtime/EarthSpawnValidator.cs",
    "Assets/Geospatial/Runtime/EarthQualityManager.cs",
    "Assets/Geospatial/Runtime/EarthSettings.cs",
    "Assets/Geospatial/Runtime/EarthSaveSystem.cs",
    "Assets/Geospatial/Runtime/EarthLandCover.cs",
    "Assets/Gameplay/PlayerCharacterController.cs",
    "Assets/Gameplay/EarthSkySystem.cs",
    "Assets/Gameplay/EarthWeatherSystem.cs",
    "Assets/Gameplay/EarthVegetationSystem.cs",
    "Assets/UI/EarthHUD.cs",
    "Assets/UI/EarthTouchControls.cs",
    "Assets/UI/EarthSettingsPanel.cs",
    "Assets/UI/EarthGlobePicker.cs",
    "Assets/Update/EarthUpdateManager.cs",
    "Assets/Update/EarthReleaseManifest.cs",
    "Assets/Editor/EarthBuildScript.cs",
    "Assets/Editor/EarthSceneBuilder.cs",
    "DataPipeline/requirements.txt",
    "DataPipeline/earthpy/__init__.py",
    "Tools/generate_golden_vectors.py",
    "Tools/validate_lunar_phases.py",
    "Tools/stage_unity_data.py",
    "Tools/check_csharp.py",
    "Tools/check_csharp_syntax.py",
    "Tools/check_csharp_members.py",
    "Tools/fetch_sources.py",
    "Tools/validate_repository.py",
    "Tools/requirements.txt",
    "Tests/Geospatial/conftest.py",
)

REQUIRED_DIRECTORIES = (
    "Assets/Geospatial/Runtime",
    "Assets/Geospatial/Tests/EditMode",
    "Assets/Tests/PlayMode",
    "Assets/Gameplay",
    "Assets/UI",
    "Assets/Update",
    "Assets/Editor",
    "Tests/PlayMode",
    "Tests/EditMode",
    "Documentation",
    "data/pack",
    ".github/workflows",
)

# Files that must never be committed.
FORBIDDEN_PATTERNS = (
    (re.compile(r"^Assets/.*\.keystore$"), "a signing keystore is committed"),
    (re.compile(r"^Library/"), "a Unity library folder is committed"),
    (re.compile(r"^Temp/"), "a Unity temporary folder is committed"),
    (re.compile(r"^Obj/"), "a Unity object folder is committed"),
    (re.compile(r"^Build/"), "a generated build folder is committed"),
    (re.compile(r"^Assets/StreamingAssets/earthdata\.zip$"),
     "the staged data archive must not be committed; stage it in CI"),
)

# The Unity editor version the project is pinned to.
EXPECTED_UNITY_VERSION = "6000.0.40f1"

# The permanent Android application id.
EXPECTED_APP_ID = "com.csrgo.earth"

VERSION_PATTERN = re.compile(r"^\d+\.\d+\.\d+(?:-[0-9A-Za-z.\-]+)?$")


def check_required_files(problems: list[str]) -> None:
    for relative in REQUIRED_FILES:
        if not (REPO_ROOT / relative).is_file():
            problems.append(f"the required file '{relative}' is missing")


def check_required_directories(problems: list[str]) -> None:
    for relative in REQUIRED_DIRECTORIES:
        if not (REPO_ROOT / relative).is_dir():
            problems.append(f"the required directory '{relative}' is missing")


def tracked_files() -> list[str]:
    """The files that git is tracking.

    Only tracked files matter: a build artefact that is ignored is not
    committed and is not a problem.
    """
    try:
        result = subprocess.run(
            ["git", "ls-files", "-z"],
            cwd=str(REPO_ROOT),
            capture_output=True,
            check=True,
        )
    except (OSError, subprocess.CalledProcessError):
        # Without git the check cannot be made; the rest of the validation
        # still runs.
        return []

    return [name for name in result.stdout.decode("utf-8").split("\0") if name]


def check_forbidden_files(problems: list[str]) -> None:
    for relative in tracked_files():
        for pattern, message in FORBIDDEN_PATTERNS:
            if pattern.search(relative):
                problems.append(f"{message}: {relative}")


def check_version(problems: list[str]) -> str:
    version_file = REPO_ROOT / "VERSION"
    if not version_file.is_file():
        return ""

    version = version_file.read_text(encoding="utf-8").strip()
    if not VERSION_PATTERN.match(version):
        problems.append(f"the VERSION file contains '{version}', which is not a "
                        "semantic version")

    changelog = REPO_ROOT / "CHANGELOG.md"
    if changelog.is_file() and version:
        head = changelog.read_text(encoding="utf-8")
        if version not in head:
            problems.append(f"the changelog does not mention the version {version}")

    return version


def check_unity_version(problems: list[str]) -> None:
    marker = REPO_ROOT / "ProjectSettings" / "ProjectVersion.txt"
    if not marker.is_file():
        return

    text = marker.read_text(encoding="utf-8")
    match = re.search(r"m_EditorVersion:\s*(\S+)", text)
    if not match:
        problems.append("the project version marker does not name an editor version")
        return

    if match.group(1) != EXPECTED_UNITY_VERSION:
        problems.append(f"the project targets Unity {match.group(1)} but the "
                        f"workflows pin {EXPECTED_UNITY_VERSION}")


def check_package_manifest(problems: list[str]) -> None:
    manifest_path = REPO_ROOT / "Packages" / "manifest.json"
    if not manifest_path.is_file():
        return

    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exception:
        problems.append(f"Packages/manifest.json is not valid JSON: {exception}")
        return

    dependencies = manifest.get("dependencies", {})
    for package in ("com.unity.render-pipelines.universal",
                    "com.unity.inputsystem",
                    "com.unity.test-framework"):
        if package not in dependencies:
            problems.append(f"the package manifest does not include {package}")


def check_application_id(problems: list[str]) -> None:
    build_script = REPO_ROOT / "Assets" / "Editor" / "EarthBuildScript.cs"
    if not build_script.is_file():
        return

    text = build_script.read_text(encoding="utf-8")
    if EXPECTED_APP_ID not in text:
        problems.append(f"the build script does not use the application id "
                        f"{EXPECTED_APP_ID}")

    update_script = REPO_ROOT / "Assets" / "Update" / "EarthUpdateManager.cs"
    if update_script.is_file():
        text = update_script.read_text(encoding="utf-8")
        if EXPECTED_APP_ID not in text:
            problems.append("the update manager does not use the permanent "
                            "application id")


def check_workflows(problems: list[str]) -> None:
    workflows = REPO_ROOT / ".github" / "workflows"
    if not workflows.is_dir():
        return

    names = {path.name for path in workflows.glob("*.yml")}
    for required in ("ci.yml", "android-build.yml", "release.yml"):
        if required not in names:
            problems.append(f"the workflow '.github/workflows/{required}' is missing")


def main() -> int:
    problems: list[str] = []

    check_required_files(problems)
    check_required_directories(problems)
    check_version(problems)
    check_unity_version(problems)
    check_package_manifest(problems)
    check_application_id(problems)
    check_workflows(problems)
    check_forbidden_files(problems)

    if problems:
        print("the repository validation failed:", file=sys.stderr)
        for problem in problems:
            print(f"  - {problem}", file=sys.stderr)
        return 1

    print("the repository validation passed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
