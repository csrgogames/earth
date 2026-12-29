// EARTH - debug overlay.
//
// Shows the facts a QA pass needs: the authoritative geographic position, the
// elevation, the dataset and resolution of the terrain under the player, the
// tile address and LOD, the streaming state, and the frame and memory
// counters.  It is deliberately textual and truthful - it reports what the
// runtime actually knows, including when the answer is "no measured
// elevation installed".

using System;
using System.Text;
using UnityEngine;

namespace EARTH.Geospatial
{
    /// <summary>On-screen performance and geospatial debug readout.</summary>
    [DisallowMultipleComponent]
    public sealed class EarthDebugOverlay : MonoBehaviour
    {
        [Tooltip("Fraction of the screen height used by the overlay text.")]
        [SerializeField] private float fontSize = 15f;

        [Tooltip("Frame counter refresh interval in seconds.")]
        [SerializeField] private float refreshInterval = 0.25f;

        [Tooltip("Vertical exaggeration applied to the terrain, for QA only.")]
        [SerializeField] private float verticalExaggeration = 1f;

        private EarthOrigin _origin;
        private EarthTerrainStreamer _streamer;
        private EarthDataCatalog _catalog;
        private EarthQualityManager _quality;
        private GUIStyle _style;
        private readonly StringBuilder _builder = new StringBuilder(1024);

        private float _frames;
        private float _elapsed;
        private float _fps;
        private float _frameMilliseconds;

        /// <summary>True when the overlay is visible.</summary>
        public bool Visible { get; set; }

        /// <summary>Vertical exaggeration used for QA.  1.0 in normal play.</summary>
        public float VerticalExaggeration
        {
            get => verticalExaggeration;
            set => verticalExaggeration = Mathf.Clamp(value, 0.1f, 10f);
        }

        private void Awake()
        {
            _origin = FindFirstObjectByType<EarthOrigin>();
            _streamer = FindFirstObjectByType<EarthTerrainStreamer>();
            _catalog = EarthDataCatalog.Instance;
            _quality = FindFirstObjectByType<EarthQualityManager>();
        }

        private void Update()
        {
            _frames++;
            _elapsed += Time.unscaledDeltaTime;

            if (_elapsed >= refreshInterval)
            {
                _fps = _frames / _elapsed;
                _frameMilliseconds = 1000f / Mathf.Max(_fps, 0.0001f);
                _frames = 0;
                _elapsed = 0f;
            }

            if (_origin == null)
            {
                _origin = FindFirstObjectByType<EarthOrigin>();
            }
        }

        private void OnGUI()
        {
            if (!Visible)
            {
                return;
            }

            if (_style == null)
            {
                _style = new GUIStyle(GUI.skin.label)
                {
                    fontSize = Mathf.RoundToInt(fontSize),
                    richText = false,
                    alignment = TextAnchor.UpperLeft,
                    wordWrap = false
                };
                _style.normal.textColor = Color.white;
            }

            _builder.Length = 0;
            BuildReport();

            GUI.backgroundColor = new Color(0f, 0f, 0f, 0.55f);
            Rect background = new Rect(8f, 8f, 520f, 320f);
            GUI.Box(background, GUIContent.none);
            GUI.Label(new Rect(18f, 14f, 500f, 310f), _builder.ToString(), _style);
        }

        private void BuildReport()
        {
            _builder.Append("EARTH - debug overlay\n");

            if (_origin == null)
            {
                _builder.Append("origin: not initialised\n");
                return;
            }

            GeodeticPosition position = _origin.ToGeodetic(
                _origin.transform.position + Vector3.up * 2f);

            _builder.AppendFormat("latitude   {0,12:F6} deg\n", position.Latitude);
            _builder.AppendFormat("longitude  {0,12:F6} deg\n", position.Longitude);
            _builder.AppendFormat("elevation  {0,12:F2} m (ellipsoidal)\n", position.Height);
            _builder.AppendFormat("origin     {0,12:F6}, {1:F6}\n",
                                  _origin.Origin.Latitude, _origin.Origin.Longitude);

            _builder.Append('\n');

            if (_catalog != null)
            {
                _builder.Append("terrain data: ");
                _builder.Append(_catalog.DescribeCoverage(position.Latitude,
                                                          position.Longitude));
                _builder.Append('\n');
            }

            if (_streamer != null)
            {
                EarthTileId tile = EarthTilingScheme.TileForPoint(
                    position.Latitude, position.Longitude, _streamer.MaximumLevel);

                _builder.AppendFormat("tile       {0} (level {1})\n", tile, tile.Level);
                _builder.AppendFormat("tiles      {0} resident, {1} in flight\n",
                                      _streamer.LoadedTileCount,
                                      _streamer.PendingTileCount);
                _builder.AppendFormat("mesh mem   {0:F1} MB\n",
                                      _streamer.ApproximateMemoryBytes / (1024f * 1024f));
            }

            _builder.Append('\n');

            if (_quality != null)
            {
                EarthQualityProfile profile = _quality.CurrentProfile;
                _builder.AppendFormat("quality    {0}\n",
                                      profile != null ? profile.displayName : "unknown");
            }

            _builder.AppendFormat("fps        {0:F1} ({1:F1} ms)\n", _fps,
                                  _frameMilliseconds);
            _builder.AppendFormat("memory     {0:F1} MB managed, {1} MB total\n",
                                  System.GC.GetTotalMemory(false) / (1024f * 1024f),
                                  SystemInfo.systemMemorySize);
            _builder.AppendFormat("gpu        {0}\n", SystemInfo.graphicsDeviceName);
            _builder.AppendFormat("api        {0}\n", SystemInfo.graphicsDeviceType);
            _builder.AppendFormat("v.exag     {0:F2}\n", verticalExaggeration);
            _builder.AppendFormat("time       {0:yyyy-MM-dd HH:mm:ss} UTC\n",
                                  DateTime.UtcNow);
        }
    }
}
