# Data sources

Every dataset that EARTH uses or intends to use, with its provenance,
licence and exact ingestion state.  The machine-readable version of this
file is [`data/manifest.json`](data/manifest.json); the two are kept in
agreement and `data/manifest.json` is validated in CI.

The ingestion state is explicit.  A dataset is either `ingested` and
actually present in the built packs, or `not_ingested` with the reason
recorded.  Nothing is presented as available when it is not.

---

## Ingested

### Natural Earth 1:10m Physical Vectors

| Field | Value |
|---|---|
| Provider | Natural Earth (NV5 / Tom Patterson, Nathaniel Vaughn Kelso) |
| Version | 5.1.1 (coastline 5.0.0-pre9) |
| Source | <https://github.com/nvkelso/natural-earth-vector> |
| Scale | 1:10,000,000 |
| CRS | EPSG:4326 (WGS84) |
| Vertical datum | not applicable; the geometry is on the WGS84 ellipsoid |
| Licence | Public domain.  Natural Earth requests attribution but requires no permission. |
| Attribution | "Made with Natural Earth. Free vector and raster map data @ naturalearthdata.com" |
| Redistribution | Permitted; the upstream README must travel with the shapefiles |
| Coverage | Global land, coastline, lakes, river and lake centrelines, bathymetry depth zones, Antarctic ice shelves |
| Ingestion state | **ingested** |

Derived products: `data/base/land_mask.tif`, `data/base/bathymetry_depth.tif`,
`data/base/base_surface.tif`, and the terrain, imagery and hydrology packs.

### Natural Earth Global Relief Raster (GRAY_LR_SR_OB)

| Field | Value |
|---|---|
| Provider | Natural Earth |
| Version | 5.1.1 |
| Scale | 1:10m |
| CRS | EPSG:4326 (WGS84) |
| Licence | Public domain |
| Ingestion state | **ingested** |

This is a **shaded relief rendering, not a digital elevation model.**  The
pipeline uses it only as an appearance layer and never converts it into
heights.  Derived product: `data/base/relief_global.tif`.

---

## Not ingested

These datasets are the ones the project should use.  They are recorded here
with the reason they are absent, so that the gap is visible rather than
implied.

### ETOPO 2022 Global Relief Model

| Field | Value |
|---|---|
| Provider | NOAA National Centers for Environmental Information (NCEI) |
| Source | <https://www.ncei.noaa.gov/products/etopo-global-relief-model> |
| Resolution | 1 arc-minute (~1.8 km) bathymetry, 1 arc-second (~30 m) land |
| Vertical datum | EGM2008 geoid, positive up |
| Licence | Public domain, no restrictions |
| Ingestion state | **not_ingested** — the provider host was not reachable from the build environment.  The `pinpacho/geodypy` mirrors that were reachable contain HTML or notebook files rather than the grid. |

### Copernicus DEM GLO-30

| Field | Value |
|---|---|
| Provider | Copernicus Programme (DLR e.V. and Airbus Defence and Space GmbH), distributed through the Copernicus Data Space Ecosystem |
| Source | <https://dataspace.copernicus.eu> |
| Resolution | 30 m (1 arc-second), latitude bands to 60° |
| Vertical datum | EGM2008 geoid, positive up |
| Licence | Free and open under the Copernicus Data Licence; attribution required |
| Ingestion state | **not_ingested** — requires a CDSE account and credentials that the build environment does not have. |

**Important:** in relevant versions GLO-30 is a *digital surface model*, not a
pure bare-earth DTM.  Forest canopy and built features affect the elevations.
Where it is used, that limitation is stated in the manifest and in the
in-application data panel rather than being presented as bare-earth truth.

### NASA SRTM 1 Arc-Second Global (SRTMGL1 v003)

| Field | Value |
|---|---|
| Provider | NASA Jet Propulsion Laboratory / USGS EROS, via the NASA LP DAAC |
| Source | <https://lpdaac.usgs.gov/products/srtmgl1v003> |
| Resolution | 1 arc-second (~30 m), 60°N to 60°S |
| Vertical datum | EGM96 geoid, positive up |
| Licence | Public domain, no restrictions |
| Ingestion state | **not_ingested** — the download host was not reachable from the build environment. |

### ESA WorldCover 10 m Land Cover

| Field | Value |
|---|---|
| Provider | European Space Agency, ESA WorldCover project |
| Source | <https://esa-worldcover.org> |
| Resolution | 10 m, 3° tiles, 2021 v200 |
| CRS | EPSG:4326 (WGS84) |
| Licence | CC BY 4.0; attribution required |
| Ingestion state | **not_ingested** — the source host was not reachable from the build environment. |

This is the intended replacement for the 0.25° Natural Earth region
classification that the game currently uses.

### HydroSHEDS (HydroRIVERS and HydroLAKES)

| Field | Value |
|---|---|
| Provider | World Wildlife Fund, Hydrosheds.org, with the HydroSHEDS technical team |
| Source | <https://www.hydrosheds.org> |
| Resolution | 15 arc-second (~500 m) |
| Licence | Free for any use with attribution |
| Ingestion state | **not_ingested** — the source host was not reachable from the build environment. |

### EGM2008 Geoid Undulation Grid

| Field | Value |
|---|---|
| Provider | U.S. National Geospatial-Intelligence Agency (NGA) |
| Resolution | 2.5 arc-minute |
| Vertical datum | The geoid the elevation sources above are referenced to |
| Licence | Public domain |
| Ingestion state | **not_ingested** — the source host was not reachable from the build environment. |

---

## What the game actually uses today

| Layer | Current source | Resolution | Honest description |
|---|---|---|---|
| Coastlines and land mask | Natural Earth 1:10m | 0.25° rasterised from 1:10m vectors | Real, generalised coastlines |
| Bathymetry | Natural Earth bathymetry depth zones | 0.25°, categorical depth classes | Real depth classes, not a measured grid |
| Terrain heights | The global base surface derived from the above | 0.25° | **Not a measured DEM.**  Land is flat. |
| Appearance | Natural Earth shaded relief | 1:10m | Real relief shading, used as imagery only |
| Rivers and lakes | Natural Earth rivers and lakes | 1:10m vectors, generalised | Real hydrology geometry |
| Land cover | Natural Earth geography regions | 0.25° | Real region classification, not a 10 m land-cover map |
| Ocean bathymetry shading | Natural Earth bathymetry shading | 1:10m | Appearance only |

## How the data is shipped

The packs are not committed to Git.  `Tools/stage_unity_data.py` packs them
deterministically into `Assets/StreamingAssets/earthdata.zip`, which the
build then includes.  On the first launch the client extracts the archive
into its private storage; the extraction is versioned, so an update replaces
the data rather than leaving stale tiles behind.

| Pack | Contents | Size on disk |
|---|---|---|
| `data/pack/terrain/` | 682 quantized-mesh tiles plus the index, levels 0–4 | 1,310,088 bytes |
| `data/pack/imagery/` | 682 JPEG tiles plus the index, levels 0–4 | 4,999,270 bytes |
| `data/pack/hydrology/` | 846 gzip tiles plus the index, levels 0–5 | 14,783,322 bytes |
| `data/pack/landcover/` | Class raster, runtime PNG and provenance JSON | 66,467 bytes |
| **Staged archive** | All of the above plus the dataset manifest | **20,500,880 bytes** |

The archive is written with a fixed timestamp and sorted entries, so an
unchanged input always produces a byte-identical archive.
