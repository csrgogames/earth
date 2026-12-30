"""EARTH geospatial data pipeline.

Pure-Python/numpy implementation of the offline pipeline that turns real
open elevation, land-cover and hydrology data into the streamable tiles
consumed by the EARTH Android client.

Modules
-------
``geodesy``          WGS84 geodetic/ECEF/ENU maths and solar/lunar position.
``tiling``           The geodetic quadtree (Cesium ``GeographicTilingScheme``).
``quantized_mesh``   ``quantized-mesh-1.0`` tile encoder/decoder.
``demio``            Elevation raster I/O, resampling and datum handling.
``tiles``            Pyramid construction and tile index generation.
``vectors``          Natural Earth vector I/O and rasterisation.
``manifest``         Dataset manifests, provenance and validation.
``cli``              Command line entry point.
"""

__version__ = "1.0.0"

__all__ = [
    "geodesy",
    "tiling",
    "quantized_mesh",
    "demio",
    "tiles",
    "vectors",
    "manifest",
]
