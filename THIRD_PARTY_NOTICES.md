# Third-party notices

This file lists the third-party code, packages, data and assets that EARTH
uses, with their licences.  The project source code is under the MIT
licence (see [`LICENSE`](LICENSE)); everything listed here keeps its own
licence.

---

## Code

### The quantized-mesh terrain format

The client reads the open `quantized-mesh-1.0` terrain format.

* Project: <https://github.com/CesiumGS/quantized-mesh>
* Licence: Apache License 2.0
* Use: the terrain tile format and the specification that the decoder
  implements.  The decoder in `Assets/Geospatial/Runtime/QuantizedMeshTile.cs`
  and the encoder in `DataPipeline/earthpy/quantized_mesh.py` were written
  for this project from the published specification; no CesiumGS source code
  was copied.

### Unity packages

The Unity project uses these packages, each under the Unity Companion
Licence or the Unity Terms of Service:

| Package | Use |
|---|---|
| `com.unity.render-pipelines.universal` | The rendering pipeline |
| `com.unity.inputsystem` | The input handling |
| `com.unity.test-framework` | The EditMode and PlayMode tests |
| `com.unity.ugui` | The interface |
| `com.unity.modules.*` | The engine modules |

### Python packages

The pipeline uses the following packages:

| Package | Licence |
|---|---|
| NumPy | BSD 3-Clause |
| Rasterio | BSD 3-Clause |
| GDAL (via Rasterio) | MIT |
| pyshp | MIT |
| pyproj | MIT |
| Shapely | BSD 3-Clause |
| Pillow | MIT-CMU |
| pytest | MIT |

## Data

### Natural Earth

* Provider: Natural Earth (NV5 / Tom Patterson, Nathaniel Vaughn Kelso)
* Source: <https://www.naturalearthdata.com> and
  <https://github.com/nvkelso/natural-earth-vector>
* Licence: **Public domain.**  Natural Earth asks for attribution but
  requires no permission.  The upstream README must accompany any
  redistribution of the shapefiles.
* Attribution: "Made with Natural Earth. Free vector and raster map data @
  naturalearthdata.com"

The layers that EARTH uses:

| Layer | Use |
|---|---|
| `ne_10m_ocean` | The ocean class of the land-cover pack |
| `ne_10m_lakes` | The inland-water class and the lakes of the hydrology pack |
| `ne_10m_rivers_lake_centerlines` | The rivers of the hydrology pack |
| `ne_10m_glaciated_areas` | The ice class of the land-cover pack |
| `ne_10m_antarctic_ice_shelves_polys` | The ice class of the land-cover pack |
| `ne_10m_geography_regions_polys` | The land-cover classes |
| `ne_10m_land`, `ne_10m_coastline` | The land mask and the base surface |
| `ne_10m_bathymetry_*` | The bathymetry depth zones |
| `10m_rasters/GRAY_LR_SR_OB` | The appearance imagery |

The full details are in [`DATA_SOURCES.md`](DATA_SOURCES.md) and in the
machine-readable [`data/manifest.json`](data/manifest.json).

### Datasets that are not included

ETOPO 2022, Copernicus DEM GLO-30, NASA SRTM 1 arc-second, ESA WorldCover,
HydroSHEDS and EGM2008 are **not** included in the build.  They are
recorded in the manifest with their licences so that the gap is explicit.
If any of them is ingested later, its licence and attribution must be added
to this file in the same change.

## Algorithms

| Algorithm | Source | Licence / note |
|---|---|---|
| The lunar position | Jean Meeus, *Astronomical Algorithms*, 2nd edition, chapter 47 | The tables and the formulas were implemented from the published algorithm; the worked example 47.a is reproduced exactly in the test suite |
| The solar position | The NOAA solar position algorithm, after Meeus | Public domain algorithm |
| The geodesic conversions | The closed-form geodetic-to-cartesian formulas and Bowring's method | Standard published formulae |
| The vertical datum | The EGM2008 geoid relation `H = h - N` | The relation is a standard; the grid is not included |
| The high-water-mark index encoding | The `quantized-mesh-1.0` specification | Apache 2.0 |

## Fonts and icons

The interface uses Unity's built-in runtime resources.  **No third-party
font, icon or logo is bundled.**  The application does not imply any
affiliation with Google Earth, NASA, ESA or any data provider, and it uses
no trademarked logo.
