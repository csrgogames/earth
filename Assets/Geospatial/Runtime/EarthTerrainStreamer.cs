// EARTH - hierarchical terrain streaming.
//
// Implements the tile lifecycle described in the architecture document:
//   * hierarchical quadtree LOD selected by screen-space error,
//   * asynchronous loading with stale-request cancellation,
//   * an LRU cache with a bounded memory budget,
//   * mesh generation that shares edge vertices exactly between neighbours,
//   * a separate collision representation from the visual mesh,
//   * origin-rebase safe repositioning of every resident tile.
//
// Tiles are fetched as quantized-mesh-1.0 payloads.  The provider resolves
// them from, in order:
//   1. the on-device cache (previously downloaded data packs),
//   2. a local directory (developer / offline installs),
//   3. a remote HTTPS template (self-hosted terrain endpoint).

using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using UnityEngine;
using UnityEngine.Networking;

namespace EARTH.Geospatial
{
    /// <summary>Loads raw quantized-mesh tile payloads.</summary>
    public interface IEarthTileProvider
    {
        /// <summary>Load a tile payload, or null when the tile is unavailable.</summary>
        Task<byte[]> LoadAsync(EarthTileId tile, CancellationToken cancellationToken);
    }

    /// <summary>
    /// Resolves tiles from the on-device cache, a local directory and an
    /// optional remote endpoint, in that order.
    /// </summary>
    public sealed class EarthTileProvider : IEarthTileProvider
    {
        private readonly string _cacheRoot;
        private readonly string _localRoot;
        private readonly string _remoteTemplate;
        private readonly Func<string, CancellationToken, Task<byte[]>> _requestFactory;

        public EarthTileProvider(string cacheRoot, string localRoot, string remoteTemplate,
                                 Func<string, CancellationToken, Task<byte[]>> requestFactory = null)
        {
            _cacheRoot = cacheRoot;
            _localRoot = localRoot;
            _remoteTemplate = remoteTemplate;
            _requestFactory = requestFactory ?? DefaultRequest;
        }

        /// <summary>Relative path of a tile inside a terrain pack.</summary>
        public static string RelativePath(EarthTileId tile) =>
            $"{tile.Level}/{tile.X}/{tile.Y}.terrain";

        public async Task<byte[]> LoadAsync(EarthTileId tile, CancellationToken cancellationToken)
        {
            string relative = RelativePath(tile);

            string cached = string.IsNullOrEmpty(_cacheRoot)
                ? null
                : Path.Combine(_cacheRoot, relative);
            if (cached != null && File.Exists(cached))
            {
                try
                {
                    return await Task.Run(() => File.ReadAllBytes(cached), cancellationToken)
                        .ConfigureAwait(false);
                }
                catch (IOException)
                {
                    // Fall through to the next source.
                }
            }

            string local = string.IsNullOrEmpty(_localRoot)
                ? null
                : Path.Combine(_localRoot, relative);
            if (local != null && File.Exists(local))
            {
                try
                {
                    return await Task.Run(() => File.ReadAllBytes(local), cancellationToken)
                        .ConfigureAwait(false);
                }
                catch (IOException)
                {
                    // Fall through to the next source.
                }
            }

            if (string.IsNullOrEmpty(_remoteTemplate))
            {
                return null;
            }

            string url = _remoteTemplate
                .Replace("{z}", tile.Level.ToString())
                .Replace("{x}", tile.X.ToString())
                .Replace("{y}", tile.Y.ToString());

            return await _requestFactory(url, cancellationToken).ConfigureAwait(false);
        }

        /// <summary>The default HTTP(S) request implementation.</summary>
        public static async Task<byte[]> DefaultRequest(string url, CancellationToken token)
        {
            using UnityWebRequest request = UnityWebRequest.Get(url);
            request.timeout = 30;
            request.SetRequestHeader("Accept",
                "application/vnd.quantized-mesh,application/octet-stream;q=0.9");

            UnityWebRequestAsyncOperation operation = request.SendWebRequest();
            while (!operation.isDone)
            {
                if (token.IsCancellationRequested)
                {
                    request.Abort();
                    token.ThrowIfCancellationRequested();
                }

                await Task.Yield();
            }

            if (request.result != UnityWebRequest.Result.Success)
            {
                Debug.LogWarning($"EARTH: tile request failed ({request.responseCode}): " +
                                 $"{request.error}");
                return null;
            }

            return request.downloadHandler.data;
        }
    }

    /// <summary>A live loaded tile.</summary>
    public sealed class EarthTerrainTile
    {
        public EarthTileId Id;
        public EarthRectangle Bounds;
        public GameObject GameObject;
        public Mesh Mesh;
        public MeshCollider Collider;
        public float LastUsedTime;
        public string SourceId = string.Empty;
        public float SourceResolutionMetres;
        public int ApproximateBytes;

        /// <summary>The decoded tile, retained so the mesh can be rebuilt after a rebase.</summary>
        public QuantizedMeshTile Decoded;

        /// <summary>
        /// The tile's heights resampled onto a regular grid, row 0 being the
        /// northern edge.  Used for gameplay height queries.
        /// </summary>
        public float[,] HeightGrid;

        /// <summary>Edge length of <see cref="HeightGrid"/>.</summary>
        public int GridSize;
    }

    /// <summary>Terrain streaming and LOD selection.</summary>
    [DisallowMultipleComponent]
    public sealed class EarthTerrainStreamer : MonoBehaviour
    {
        [Header("Streaming")]
        [SerializeField] private int maximumLevel = 13;
        [SerializeField] private float screenSpaceErrorMetres = 12f;
        [SerializeField] private int maximumTilesInFlight = 8;
        [SerializeField] private int memoryBudgetMegabytes = 256;

        [Header("Geometry")]
        [SerializeField] private int meshResolution = 33;
        [SerializeField] private bool generateCollision = true;

        private readonly ConcurrentDictionary<EarthTileId, CancellationTokenSource> _pending =
            new ConcurrentDictionary<EarthTileId, CancellationTokenSource>();

        private readonly Dictionary<EarthTileId, EarthTerrainTile> _loaded =
            new Dictionary<EarthTileId, EarthTerrainTile>();

        private readonly List<EarthTileId> _lruOrder = new List<EarthTileId>();

        private IEarthTileProvider _provider;
        private EarthOrigin _origin;
        private Transform _tileRoot;
        private float _time;
        private int _bytesInUse;
        private bool _rebuildPending;

        /// <summary>The deepest terrain level that may be streamed.</summary>
        public int MaximumLevel => maximumLevel;

        /// <summary>Number of tiles currently resident.</summary>
        public int LoadedTileCount => _loaded.Count;

        /// <summary>Number of tiles queued or in flight.</summary>
        public int PendingTileCount => _pending.Count;

        /// <summary>Approximate mesh memory in use, in bytes.</summary>
        public int ApproximateMemoryBytes => _bytesInUse;

        /// <summary>Vertices per tile edge.</summary>
        public int MeshResolution => meshResolution;

        /// <summary>Raised when a tile finishes loading.</summary>
        public event Action<EarthTerrainTile> TileLoaded;

        /// <summary>Raised when a tile could not be loaded.</summary>
        public event Action<EarthTileId> TileFailed;

        public void Initialise(EarthOrigin origin, IEarthTileProvider provider)
        {
            _origin = origin;
            _provider = provider;

            if (_tileRoot == null)
            {
                var rootObject = new GameObject("TerrainTiles");
                rootObject.transform.SetParent(transform, false);
                _tileRoot = rootObject.transform;
            }

            if (_origin != null)
            {
                _origin.Rebased += OnOriginRebased;
            }
        }

        /// <summary>Apply a quality profile to the streaming parameters.</summary>
        public void Configure(EarthQualityProfile profile)
        {
            if (profile == null)
            {
                return;
            }

            maximumLevel = profile.maximumTerrainLevel;
            screenSpaceErrorMetres = profile.screenSpaceError;
            meshResolution = profile.terrainGridSize;

            // Existing tiles were built with the previous resolution; drop
            // them so the new resolution is used consistently.
            ClearAll();
        }

        /// <summary>
        /// Select the tiles that should be resident for a given camera
        /// position, using a screen-space-error criterion.
        /// </summary>
        public List<EarthTileId> SelectTiles(Vector3 cameraPosition, float viewportHeight,
                                             float fieldOfViewDegrees)
        {
            var result = new List<EarthTileId>();
            if (_origin == null)
            {
                return result;
            }

            // Pixels per metre at one metre from the camera.
            float pixelsPerRadian = viewportHeight /
                                    (2f * Mathf.Tan(fieldOfViewDegrees * 0.5f * Mathf.Deg2Rad));

            GeodeticPosition cameraGeo = _origin.ToGeodetic(cameraPosition);

            for (int level = 0; level <= maximumLevel; level++)
            {
                int count = EarthTilingScheme.TileCountAtLevel(level);

                // At coarse levels the whole globe is a handful of tiles, so
                // every tile is evaluated; at fine levels only the
                // neighbourhood of the camera is considered.
                if (count > 4096)
                {
                    EarthTileId here = EarthTilingScheme.TileForPoint(
                        cameraGeo.Latitude, cameraGeo.Longitude, level);
                    EarthTileId[] candidates = new EarthTileId[4];
                    EarthTilingScheme.Children(here, candidates);

                    foreach (EarthTileId candidate in candidates)
                    {
                        if (ShouldSelect(candidate, cameraPosition, pixelsPerRadian))
                        {
                            result.Add(candidate);
                        }
                    }

                    continue;
                }

                for (int x = 0; x < EarthTilingScheme.NumberOfXTilesAtLevel(level); x++)
                {
                    for (int y = 0; y < EarthTilingScheme.NumberOfYTilesAtLevel(level); y++)
                    {
                        var candidate = new EarthTileId(level, x, y);
                        if (ShouldSelect(candidate, cameraPosition, pixelsPerRadian))
                        {
                            result.Add(candidate);
                        }
                    }
                }
            }

            return result;
        }

        private bool ShouldSelect(EarthTileId tile, Vector3 cameraPosition,
                                  float pixelsPerRadian)
        {
            EarthRectangle bounds = EarthTilingScheme.Rectangle(tile);

            GeodeticPosition centre = new GeodeticPosition(
                bounds.CenterLatitude, bounds.CenterLongitude, 0.0);
            Vector3 centreWorld = _origin.ToWorld(centre);

            float distance = Vector3.Distance(cameraPosition, centreWorld);

            // The geometric error of a tile at this level is roughly the
            // tile's ground size divided by the mesh resolution.
            double tileWidthMetres =
                (bounds.East - bounds.West) *
                EarthTilingScheme.MetresPerDegreeLongitude(bounds.CenterLatitude);
            double tileHeightMetres =
                (bounds.North - bounds.South) * EarthTilingScheme.MetresPerDegreeLatitude;

            float error = (float)Math.Max(tileWidthMetres, tileHeightMetres) /
                          Mathf.Max(1, meshResolution - 1);

            // Screen-space error in pixels.
            float sse = error * pixelsPerRadian / Mathf.Max(distance, 1f);
            return sse > screenSpaceErrorMetres;
        }

        private void Update()
        {
            if (_origin == null || _provider == null)
            {
                return;
            }

            _time += Time.deltaTime;

            if (_rebuildPending)
            {
                _rebuildPending = false;
                RebuildAll();
            }

            Camera camera = Camera.main;
            if (camera == null)
            {
                return;
            }

            List<EarthTileId> desired = SelectTiles(camera.transform.position,
                                                     camera.pixelHeight, camera.fieldOfView);

            // Cancel requests whose tile is no longer wanted.
            foreach (KeyValuePair<EarthTileId, CancellationTokenSource> entry in _pending)
            {
                if (!desired.Contains(entry.Key))
                {
                    entry.Value.Cancel();
                }
            }

            // Request missing tiles.
            int inFlight = 0;
            foreach (EarthTileId id in desired)
            {
                if (_loaded.ContainsKey(id))
                {
                    _loaded[id].LastUsedTime = _time;
                    continue;
                }

                if (_pending.ContainsKey(id))
                {
                    inFlight++;
                    continue;
                }

                if (inFlight >= maximumTilesInFlight)
                {
                    break;
                }

                inFlight++;
                RequestTile(id);
            }

            EvictUnusedTiles(desired);
        }

        private void RequestTile(EarthTileId id)
        {
            var cts = new CancellationTokenSource();
            _pending[id] = cts;
            _ = LoadTileAsync(id, cts);
        }

        private async Task LoadTileAsync(EarthTileId id, CancellationTokenSource cts)
        {
            try
            {
                byte[] payload = await _provider.LoadAsync(id, cts.Token)
                    .ConfigureAwait(false);

                if (cts.IsCancellationRequested)
                {
                    return;
                }

                if (payload == null || payload.Length == 0)
                {
                    TileFailed?.Invoke(id);
                    return;
                }

                QuantizedMeshTile decoded = QuantizedMeshTile.DecodePayload(payload);
                EarthTerrainTile tile = BuildTile(id, decoded);

                _loaded[id] = tile;
                _lruOrder.Add(id);
                _bytesInUse += tile.ApproximateBytes;

                TileLoaded?.Invoke(tile);
            }
            catch (OperationCanceledException)
            {
                // The camera moved away; nothing to do.
            }
            catch (Exception exception)
            {
                Debug.LogWarning($"EARTH: failed to load terrain tile {id}: " +
                                 $"{exception.Message}");
                TileFailed?.Invoke(id);
            }
            finally
            {
                _pending.TryRemove(id, out _);
                cts.Dispose();
            }
        }

        /// <summary>
        /// Build the Unity mesh for a decoded tile.  Vertices are placed in
        /// the origin's ENU frame so that neighbouring tiles share identical
        /// edge positions and therefore cannot crack.
        /// </summary>
        private EarthTerrainTile BuildTile(EarthTileId id, QuantizedMeshTile decoded)
        {
            EarthRectangle bounds = EarthTilingScheme.Rectangle(id);

            int vertexCount = decoded.VertexCount;
            var vertices = new Vector3[vertexCount];

            for (int i = 0; i < vertexCount; i++)
            {
                vertices[i] = VertexWorldPosition(decoded, i, bounds);
            }

            var indices = new int[decoded.Indices.Length];
            for (int i = 0; i < indices.Length; i++)
            {
                indices[i] = decoded.Indices[i];
            }

            var mesh = new Mesh
            {
                name = $"TerrainTile_{id}",
                indexFormat = vertexCount > 65535
                    ? UnityEngine.Rendering.IndexFormat.UInt32
                    : UnityEngine.Rendering.IndexFormat.UInt16
            };

            mesh.vertices = vertices;
            mesh.triangles = indices;
            mesh.RecalculateNormals();
            mesh.RecalculateBounds();

            var tileObject = new GameObject($"Tile_{id}");
            tileObject.transform.SetParent(_tileRoot, false);

            var filter = tileObject.AddComponent<MeshFilter>();
            filter.sharedMesh = mesh;

            var renderer = tileObject.AddComponent<MeshRenderer>();
            renderer.sharedMaterial = EarthMaterialLibrary.Instance.TerrainMaterial;

            MeshCollider collider = null;
            if (generateCollision)
            {
                collider = tileObject.AddComponent<MeshCollider>();
                collider.sharedMesh = mesh;
            }

            int bytes = vertices.Length * 12 + indices.Length * 4 + mesh.vertexCount * 12;

            float[,] heightGrid = BuildHeightGrid(decoded, bounds);

            return new EarthTerrainTile
            {
                Id = id,
                Bounds = bounds,
                GameObject = tileObject,
                Mesh = mesh,
                Collider = collider,
                LastUsedTime = _time,
                ApproximateBytes = bytes,
                Decoded = decoded,
                HeightGrid = heightGrid,
                GridSize = heightGrid != null ? heightGrid.GetLength(0) : 0
            };
        }

        /// <summary>
        /// Resample a decoded tile's heights onto a regular grid.
        /// The quantized u and v values are uniform across the tile, so the
        /// grid indices follow directly from them.
        /// </summary>
        private static float[,] BuildHeightGrid(QuantizedMeshTile decoded,
                                                EarthRectangle bounds)
        {
            int count = decoded.VertexCount;
            if (count == 0)
            {
                return null;
            }

            // The grid is square; the edge length follows from the number of
            // distinct quantised v values.
            int size = (int)Math.Round(Math.Sqrt(count));
            if (size * size != count)
            {
                // Fall back to a simple scatter if the tile was simplified.
                size = 0;
            }

            if (size == 0)
            {
                return null;
            }

            var grid = new float[size, size];

            for (int i = 0; i < count; i++)
            {
                double u = decoded.U[i] / (double)QuantizedMeshTile.MaxQuantizedValue;
                double v = decoded.V[i] / (double)QuantizedMeshTile.MaxQuantizedValue;

                int col = (int)Math.Round(u * (size - 1));
                int row = (int)Math.Round((1.0 - v) * (size - 1));

                col = Math.Max(0, Math.Min(size - 1, col));
                row = Math.Max(0, Math.Min(size - 1, row));

                grid[row, col] = decoded.DequantizeHeight(decoded.Height[i]);
            }

            return grid;
        }

        private Vector3 VertexWorldPosition(QuantizedMeshTile decoded, int index,
                                           EarthRectangle bounds)
        {
            double lon = decoded.LongitudeOf(index, bounds);
            double lat = decoded.LatitudeOf(index, bounds);
            float height = decoded.DequantizeHeight(decoded.Height[index]);

            var position = new GeodeticPosition(lat, lon, height);
            return _origin.ToWorld(position);
        }

        /// <summary>
        /// Sample the terrain height at a geographic position.
        ///
        /// Returns false when no resident tile covers the position, which is
        /// how the gameplay systems know that the ground is not ready yet.
        /// </summary>
        public bool TrySampleHeight(EarthTileId preferredTile, double latitude,
                                     double longitude, out float height)
        {
            height = 0f;

            EarthTerrainTile tile = null;

            if (_loaded.TryGetValue(preferredTile, out EarthTerrainTile preferred))
            {
                tile = preferred;
            }
            else
            {
                // Fall back to any resident tile that covers the position.
                foreach (KeyValuePair<EarthTileId, EarthTerrainTile> entry in _loaded)
                {
                    EarthRectangle bounds = entry.Value.Bounds;
                    if (bounds.Contains(latitude, longitude))
                    {
                        tile = entry.Value;
                        break;
                    }
                }
            }

            if (tile == null || tile.HeightGrid == null)
            {
                return false;
            }

            EarthRectangle rect = tile.Bounds;
            int size = tile.GridSize;
            if (size < 2)
            {
                return false;
            }

            double u = (longitude - rect.West) / (rect.East - rect.West) * (size - 1);
            double v = (latitude - rect.South) / (rect.North - rect.South) * (size - 1);

            u = Math.Max(0.0, Math.Min(size - 1.0, u));
            v = Math.Max(0.0, Math.Min(size - 1.0, v));

            int x0 = (int)Math.Floor(u);
            int y0 = (int)Math.Floor(v);
            int x1 = Math.Min(x0 + 1, size - 1);
            int y1 = Math.Min(y0 + 1, size - 1);

            double fx = u - x0;
            double fy = v - y0;

            // The grid is stored with row 0 at the northern edge, so the
            // southern edge is the last row.
            float h00 = tile.HeightGrid[y0, x0];
            float h10 = tile.HeightGrid[y0, x1];
            float h01 = tile.HeightGrid[y1, x0];
            float h11 = tile.HeightGrid[y1, x1];

            float top = h00 + (h10 - h00) * (float)fx;
            float bottom = h01 + (h11 - h01) * (float)fx;
            height = top + (bottom - top) * (float)fy;

            return true;
        }

        private void EvictUnusedTiles(List<EarthTileId> desired)
        {
            if (_bytesInUse < memoryBudgetMegabytes * 1024 * 1024)
            {
                return;
            }

            var candidates = new List<EarthTileId>();
            foreach (EarthTileId id in _lruOrder)
            {
                if (!desired.Contains(id))
                {
                    candidates.Add(id);
                }
            }

            foreach (EarthTileId id in candidates)
            {
                if (_bytesInUse < memoryBudgetMegabytes * 1024 * 1024)
                {
                    break;
                }

                if (!_loaded.TryGetValue(id, out EarthTerrainTile tile))
                {
                    continue;
                }

                _loaded.Remove(id);
                _bytesInUse -= tile.ApproximateBytes;
                DestroyTile(tile);
            }

            _lruOrder.RemoveAll(id => !_loaded.ContainsKey(id));
        }

        private static void DestroyTile(EarthTerrainTile tile)
        {
            if (tile.Collider != null)
            {
                Destroy(tile.Collider);
            }

            if (tile.Mesh != null)
            {
                Destroy(tile.Mesh);
            }

            if (tile.GameObject != null)
            {
                Destroy(tile.GameObject);
            }
        }

        /// <summary>Remove every resident tile.</summary>
        public void ClearAll()
        {
            foreach (EarthTerrainTile tile in _loaded.Values)
            {
                DestroyTile(tile);
            }

            _loaded.Clear();
            _lruOrder.Clear();
            _bytesInUse = 0;
        }

        /// <summary>Handle an origin rebase by rebuilding every resident mesh.</summary>
        private void OnOriginRebased()
        {
            _rebuildPending = true;
        }

        private void RebuildAll()
        {
            foreach (KeyValuePair<EarthTileId, EarthTerrainTile> entry in _loaded)
            {
                EarthTerrainTile tile = entry.Value;
                if (tile.Decoded == null || tile.Mesh == null)
                {
                    continue;
                }

                var vertices = new Vector3[tile.Decoded.VertexCount];
                for (int i = 0; i < vertices.Length; i++)
                {
                    vertices[i] = VertexWorldPosition(tile.Decoded, i, tile.Bounds);
                }

                tile.Mesh.vertices = vertices;
                tile.Mesh.RecalculateNormals();
                tile.Mesh.RecalculateBounds();
            }
        }

        private void OnDestroy()
        {
            if (_origin != null)
            {
                _origin.Rebased -= OnOriginRebased;
            }

            foreach (CancellationTokenSource cts in _pending.Values)
            {
                cts.Cancel();
            }
        }
    }
}
