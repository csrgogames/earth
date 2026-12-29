"""Dataset manifest schema, provenance records and validation.

Every dataset that contributes to the EARTH world must be described by a
manifest entry that records, at minimum:

* name and provider
* version / publication date
* original download URL
* download date
* licence and the relevant terms
* required attribution text
* CRS and vertical datum
* resolution and coverage
* processing steps applied by this project
* whether redistribution is permitted
* whether commercial use is permitted
* any restrictions or attribution obligations

The validator is used both by the offline pipeline and by the CI workflow, so
a manifest that omits a required field fails the build rather than silently
shipping incomplete provenance.
"""

from __future__ import annotations

import json
import os
from dataclasses import asdict, dataclass, field
from typing import Dict, List, Optional

MANIFEST_SCHEMA = "earth-data-manifest/1.0"

REQUIRED_FIELDS = (
    "name",
    "ingestion_status",
    "provider",
    "version",
    "source_url",
    "download_date",
    "licence",
    "attribution",
    "crs",
    "vertical_datum",
    "resolution",
    "coverage",
    "processing_steps",
    "redistribution_permitted",
    "commercial_use_permitted",
)


@dataclass
class DatasetEntry:
    """A single dataset record inside ``data/manifest.json``."""

    name: str
    ingestion_status: str
    provider: str
    version: str
    source_url: str
    download_date: str
    licence: str
    attribution: str
    crs: str
    vertical_datum: str
    resolution: str
    coverage: str
    processing_steps: List[str] = field(default_factory=list)
    redistribution_permitted: bool = True
    commercial_use_permitted: bool = True
    restrictions: str = ""
    sha256: str = ""
    derived_products: List[str] = field(default_factory=list)
    notes: str = ""

    def to_dict(self) -> Dict:
        return asdict(self)

    @classmethod
    def from_dict(cls, payload: Dict) -> "DatasetEntry":
        known = {f for f in cls.__dataclass_fields__}  # type: ignore[attr-defined]
        return cls(**{k: v for k, v in payload.items() if k in known})


@dataclass
class DataManifest:
    """The top level of ``data/manifest.json``."""

    datasets: List[DatasetEntry] = field(default_factory=list)
    schema: str = MANIFEST_SCHEMA
    generated: str = ""
    project: str = "EARTH"
    notes: str = ""

    def to_dict(self) -> Dict:
        return {
            "schema": self.schema,
            "project": self.project,
            "generated": self.generated,
            "notes": self.notes,
            "datasets": [d.to_dict() for d in self.datasets],
        }

    @classmethod
    def from_dict(cls, payload: Dict) -> "DataManifest":
        datasets = [DatasetEntry.from_dict(d) for d in payload.get("datasets", [])]
        return cls(
            datasets=datasets,
            schema=payload.get("schema", MANIFEST_SCHEMA),
            generated=payload.get("generated", ""),
            project=payload.get("project", "EARTH"),
            notes=payload.get("notes", ""),
        )


def validate_manifest(payload: Dict) -> List[str]:
    """Validate a manifest payload.

    Returns a list of human-readable error strings.  An empty list means the
    manifest is valid.
    """
    errors: List[str] = []

    if payload.get("schema") != MANIFEST_SCHEMA:
        errors.append(
            f"schema must be {MANIFEST_SCHEMA!r}, got {payload.get('schema')!r}"
        )

    datasets = payload.get("datasets")
    if not isinstance(datasets, list) or not datasets:
        errors.append("datasets must be a non-empty list")
        return errors

    seen_names = set()
    for index, entry in enumerate(datasets):
        prefix = f"datasets[{index}]"
        if not isinstance(entry, dict):
            errors.append(f"{prefix}: must be an object")
            continue
        for required in REQUIRED_FIELDS:
            if required not in entry:
                errors.append(f"{prefix}: missing required field {required!r}")
                continue
            value = entry[required]
            if required == "download_date" and entry.get("ingestion_status") != "ingested":
                # A dataset that has not been ingested has no download date;
                # the absence must be explicit rather than a placeholder.
                if not isinstance(value, str):
                    errors.append(f"{prefix}: 'download_date' must be a string")
                continue
            if value is None or (isinstance(value, str) and not value.strip()):
                errors.append(f"{prefix}: field {required!r} must not be empty")
            elif required == "processing_steps" and not isinstance(value, list):
                errors.append(f"{prefix}: 'processing_steps' must be a list")
            elif required in (
                "redistribution_permitted",
                "commercial_use_permitted",
            ) and not isinstance(value, bool):
                errors.append(f"{prefix}: {required!r} must be a boolean")

        name = entry.get("name")
        if isinstance(name, str):
            if name in seen_names:
                errors.append(f"{prefix}: duplicate dataset name {name!r}")
            seen_names.add(name)

        url = entry.get("source_url")
        if isinstance(url, str) and url and not url.startswith(("http://", "https://")):
            errors.append(f"{prefix}: 'source_url' must be an http(s) URL")

        status = entry.get("ingestion_status")
        if status not in ("ingested", "not_ingested"):
            errors.append(
                f"{prefix}: 'ingestion_status' must be 'ingested' or 'not_ingested'"
            )

        date = entry.get("download_date")
        if isinstance(date, str) and date and len(date) != 10:
            errors.append(
                f"{prefix}: 'download_date' must be an ISO-8601 date (YYYY-MM-DD)"
            )

    return errors


def load_manifest(path: str) -> DataManifest:
    with open(path, "r", encoding="utf-8") as handle:
        return DataManifest.from_dict(json.load(handle))


def save_manifest(manifest: DataManifest, path: str) -> None:
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    with open(path, "w", encoding="utf-8") as handle:
        json.dump(manifest.to_dict(), handle, indent=2, sort_keys=True)
        handle.write("\n")
