"""Shared pytest configuration for the EARTH geospatial test suite.

The tests exercise the same code that builds the tiles shipped to the Android
client, so they import the pipeline package directly from ``DataPipeline``.
"""

from __future__ import annotations

import os
import sys

TESTS_DIR = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.abspath(os.path.join(TESTS_DIR, "..", ".."))
PIPELINE_DIR = os.path.join(REPO_ROOT, "DataPipeline")
DATA_DIR = os.path.join(REPO_ROOT, "data")

for path in (PIPELINE_DIR, REPO_ROOT):
    if path not in sys.path:
        sys.path.insert(0, path)
