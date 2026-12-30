// EARTH - quality tiers.
//
// Four tiers are exposed.  "Ultra" is only offered when the device reports
// enough memory and a capable GPU; it is never shown otherwise, because
// offering a tier that makes the game unstable is worse than not having it.
//
// The manager applies the tier to the renderer, the terrain streamer, the
// vegetation system and the atmosphere so that a single setting changes the
// whole presentation consistently.

using System;
using System.Collections.Generic;
using UnityEngine;
using UnityEngine.Rendering;
using UnityEngine.Rendering.Universal;

// QualitySettings.shadowResolution is the built-in engine enum; both it and
// the URP enum are named ShadowResolution, so alias the engine one here.
using ShadowResolution = UnityEngine.ShadowResolution;

namespace EARTH.Geospatial
{
    /// <summary>The available quality tiers.</summary>
    public enum EarthQualityTier
    {
        Low = 0,
        Medium = 1,
        High = 2,
        Ultra = 3
    }

    /// <summary>Per-tier configuration.</summary>
    [Serializable]
    public sealed class EarthQualityProfile
    {
        [Tooltip("Display name shown in the settings panel.")]
        public string displayName = "Medium";

        [Tooltip("Target frame rate. 0 means uncapped.")]
        public int targetFrameRate = 60;

        [Tooltip("Render scale applied to the URP camera.")]
        [Range(0.5f, 2f)] public float renderScale = 1f;

        [Tooltip("Shadow distance in metres.")]
        public float shadowDistance = 80f;

        [Tooltip("Number of shadow cascades.")]
        [Range(1, 4)] public int shadowCascades = 2;

        [Tooltip("Quality of the shadow map.")]
        public ShadowResolution shadowResolution = ShadowResolution.Medium;

        [Tooltip("Maximum terrain LOD level that may be streamed.")]
        public int maximumTerrainLevel = 11;

        [Tooltip("Terrain vertices per tile edge.")]
        public int terrainGridSize = 33;

        [Tooltip("Screen-space error threshold in metres.")]
        public float screenSpaceError = 16f;

        [Tooltip("Vegetation instances per 100 square metres.")]
        public float vegetationDensity = 1f;

        [Tooltip("Maximum vegetation draw distance in metres.")]
        public float vegetationDrawDistance = 180f;

        [Tooltip("Enable the volumetric-ish cloud layer.")]
        public bool volumetricClouds;

        [Tooltip("Enable cloud shadows.")]
        public bool cloudShadows;

        [Tooltip("Water surface tessellation density.")]
        [Range(1, 8)] public int waterDetail = 2;

        [Tooltip("Atmospheric scattering quality.")]
        public int atmosphereQuality = 1;

        [Tooltip("Enable soft shadows on the terrain and vegetation.")]
        public bool softShadows = true;
    }

    /// <summary>Applies and persists the quality tier.</summary>
    [DisallowMultipleComponent]
    public sealed class EarthQualityManager : MonoBehaviour
    {
        [SerializeField] private EarthQualityTier currentTier = EarthQualityTier.Medium;
        [SerializeField] private List<EarthQualityProfile> profiles = new List<EarthQualityProfile>();

        private EarthTerrainStreamer _streamer;
        private EarthOrigin _origin;

        /// <summary>Raised after the tier changes.</summary>
        public event Action<EarthQualityTier> TierChanged;

        /// <summary>The active tier.</summary>
        public EarthQualityTier CurrentTier => currentTier;

        /// <summary>The profile of the active tier.</summary>
        public EarthQualityProfile CurrentProfile =>
            profiles != null && profiles.Count > (int)currentTier
                ? profiles[(int)currentTier]
                : null;

        /// <summary>All tiers that may be offered on this device.</summary>
        public IReadOnlyList<EarthQualityTier> AvailableTiers
        {
            get
            {
                var tiers = new List<EarthQualityTier>();
                foreach (EarthQualityTier tier in Enum.GetValues(typeof(EarthQualityTier)))
                {
                    if (IsTierSupported(tier))
                    {
                        tiers.Add(tier);
                    }
                }

                return tiers;
            }
        }

        private void Awake()
        {
            BuildDefaultProfiles();
            Apply(currentTier, false);
        }

        private void Start()
        {
            _streamer = FindFirstObjectByType<EarthTerrainStreamer>();
            _origin = FindFirstObjectByType<EarthOrigin>();
        }

        /// <summary>True when the device can run the given tier.</summary>
        public bool IsTierSupported(EarthQualityTier tier)
        {
            if (tier != EarthQualityTier.Ultra)
            {
                return true;
            }

            // Ultra is reserved for devices with at least 6 GB of system
            // memory and a GPU that reports a capable shader level.
            int systemMemoryMb = SystemInfo.systemMemorySize;
            int graphicsMemoryMb = SystemInfo.graphicsMemorySize;
            int shaderLevel = SystemInfo.graphicsShaderLevel;

            return systemMemoryMb >= 6144 && graphicsMemoryMb >= 4096 && shaderLevel >= 45;
        }

        /// <summary>Set the quality tier and apply it.</summary>
        public void SetTier(EarthQualityTier tier, bool persist = true)
        {
            if (!IsTierSupported(tier))
            {
                Debug.LogWarning(
                    $"EARTH: quality tier {tier} is not supported on this device; " +
                    "keeping the current tier.");
                return;
            }

            Apply(tier, persist);
            TierChanged?.Invoke(tier);
        }

        /// <summary>Apply the tier to the renderer and the subsystems.</summary>
        public void Apply(EarthQualityTier tier, bool persist)
        {
            currentTier = tier;
            EarthQualityProfile profile = CurrentProfile;
            if (profile == null)
            {
                return;
            }

            Application.targetFrameRate = profile.targetFrameRate;
            QualitySettings.shadowDistance = profile.shadowDistance;
            QualitySettings.shadowCascades = profile.shadowCascades;
            QualitySettings.shadowResolution = profile.shadowResolution;

            // URP 17 removed the per-camera render scale; the scale now
            // lives on the pipeline asset and applies to every camera.
            UniversalRenderPipelineAsset pipelineAsset =
                GraphicsSettings.renderPipelineAsset as UniversalRenderPipelineAsset;
            if (pipelineAsset != null)
            {
                pipelineAsset.renderScale = profile.renderScale;
            }

            if (_streamer != null)
            {
                _streamer.Configure(profile);
            }

            if (persist)
            {
                EarthSettings.SetInt("quality.tier", (int)tier);
            }
        }

        private void BuildDefaultProfiles()
        {
            if (profiles != null && profiles.Count >= 4)
            {
                return;
            }

            profiles = new List<EarthQualityProfile>
            {
                new EarthQualityProfile
                {
                    displayName = "Low",
                    targetFrameRate = 30,
                    renderScale = 0.7f,
                    shadowDistance = 40f,
                    shadowCascades = 1,
                    shadowResolution = ShadowResolution.Low,
                    maximumTerrainLevel = 9,
                    terrainGridSize = 17,
                    screenSpaceError = 32f,
                    vegetationDensity = 0.25f,
                    vegetationDrawDistance = 90f,
                    volumetricClouds = false,
                    cloudShadows = false,
                    waterDetail = 1,
                    atmosphereQuality = 0,
                    softShadows = false
                },
                new EarthQualityProfile
                {
                    displayName = "Medium",
                    targetFrameRate = 60,
                    renderScale = 0.85f,
                    shadowDistance = 70f,
                    shadowCascades = 2,
                    shadowResolution = ShadowResolution.Medium,
                    maximumTerrainLevel = 11,
                    terrainGridSize = 33,
                    screenSpaceError = 18f,
                    vegetationDensity = 0.6f,
                    vegetationDrawDistance = 140f,
                    volumetricClouds = false,
                    cloudShadows = false,
                    waterDetail = 2,
                    atmosphereQuality = 1,
                    softShadows = true
                },
                new EarthQualityProfile
                {
                    displayName = "High",
                    targetFrameRate = 60,
                    renderScale = 1f,
                    shadowDistance = 110f,
                    shadowCascades = 3,
                    shadowResolution = ShadowResolution.High,
                    maximumTerrainLevel = 12,
                    terrainGridSize = 33,
                    screenSpaceError = 12f,
                    vegetationDensity = 1f,
                    vegetationDrawDistance = 220f,
                    volumetricClouds = true,
                    cloudShadows = true,
                    waterDetail = 4,
                    atmosphereQuality = 2,
                    softShadows = true
                },
                new EarthQualityProfile
                {
                    displayName = "Ultra",
                    targetFrameRate = 60,
                    renderScale = 1f,
                    shadowDistance = 160f,
                    shadowCascades = 4,
                    shadowResolution = ShadowResolution.VeryHigh,
                    maximumTerrainLevel = 13,
                    terrainGridSize = 65,
                    screenSpaceError = 8f,
                    vegetationDensity = 1.6f,
                    vegetationDrawDistance = 320f,
                    volumetricClouds = true,
                    cloudShadows = true,
                    waterDetail = 8,
                    atmosphereQuality = 3,
                    softShadows = true
                }
            };
        }
    }
}
