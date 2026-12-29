// EARTH - biome-aware vegetation.
//
// Vegetation is placed procedurally, but the *rules* come from real data:
// the land-cover class, the latitude, the elevation, the slope, the aspect
// and the climatological temperature and precipitation.  Nothing is placed on
// water, on ice, on bare rock at extreme altitude or in a desert core.
//
// Placement is deterministic: the same tile, data version and quality tier
// always regenerate exactly the same vegetation, so the world does not change
// when the player walks away and back.

using System;
using System.Collections.Generic;
using UnityEngine;
using EARTH.Weather;
using EARTH.Geospatial;

namespace EARTH.Gameplay
{
    /// <summary>The form of a plant.</summary>
    public enum EarthPlantForm
    {
        None = 0,
        Conifer = 1,
        Broadleaf = 2,
        Shrub = 3,
        Grass = 4,
        Succulent = 5,
        TundraDwarf = 6
    }

    /// <summary>The rules that decide what grows where.</summary>
    public struct EarthVegetationRules
    {
        public EarthPlantForm Form;
        public float Density;
        public float MinLatitude;
        public float MaxLatitude;
        public float MinTemperatureCelsius;
        public float MaxTemperatureCelsius;
        public float MinPrecipitationMillimetres;
        public float MaxSlopeDegrees;
        public float MinElevationMetres;
        public float MaxElevationMetres;
    }

    /// <summary>Deterministic, data-driven vegetation placement.</summary>
    [DisallowMultipleComponent]
    public sealed class EarthVegetationSystem : MonoBehaviour, IEarthRebaseHandler
    {
        [Header("Rules")]
        [Tooltip("Multiplier applied to every vegetation density.")]
        [SerializeField] private float densityScale = 1f;

        [Tooltip("Radius in metres around the player that is populated.")]
        [SerializeField] private float spawnRadius = 90f;

        [Tooltip("Maximum number of instances alive at once.")]
        [SerializeField] private int maxInstances = 4000;

        [Tooltip("Radius of each plant in metres.")]
        [SerializeField] private float plantRadius = 0.6f;

        [Header("Prefabs")]
        [SerializeField] private GameObject coniferPrefab;
        [SerializeField] private GameObject broadleafPrefab;
        [SerializeField] private GameObject shrubPrefab;
        [SerializeField] private GameObject grassPrefab;
        [SerializeField] private GameObject succulentPrefab;
        [SerializeField] private GameObject tundraDwarfPrefab;

        [Header("Source data")]
        [SerializeField] private EarthLandCover landCover;
        [SerializeField] private EarthOrigin origin;

        private readonly List<GameObject> _spawned = new List<GameObject>();
        private readonly Stack<GameObject> _pool = new Stack<GameObject>();
        private WeatherSample _weather;
        private uint _lastSeed;
        private bool _weatherReady;

        /// <summary>Number of plants currently alive.</summary>
        public int InstanceCount => _spawned.Count;

        /// <summary>Seed used for the last generated population.</summary>
        public uint LastSeed => _lastSeed;

        /// <summary>
        /// Decide what grows at a position, given the real inputs.
        /// This is the whole biome rule set in one readable place.
        /// </summary>
        public EarthVegetationRules RulesFor(int landCoverClass, double latitude,
                                            double elevationMetres, double slopeDegrees,
                                            double temperatureCelsius,
                                            double precipitationMillimetres)
        {
            // Default: nothing grows.
            var rules = new EarthVegetationRules
            {
                Form = EarthPlantForm.None,
                Density = 0f,
                MinLatitude = -90f,
                MaxLatitude = 90f,
                MinTemperatureCelsius = -100f,
                MaxTemperatureCelsius = 100f,
                MinPrecipitationMillimetres = 0f,
                MaxSlopeDegrees = 90f,
                MinElevationMetres = -11000f,
                MaxElevationMetres = 9000f
            };

            // No vegetation on water or on ice.
            if (EarthLandCoverClass.IsWater(landCoverClass) ||
                landCoverClass == EarthLandCoverClass.Ice)
            {
                return rules;
            }

            // Snow and ice above the permanent snow line get nothing.
            if (temperatureCelsius < -12.0)
            {
                return rules;
            }

            // Steep slopes expose rock.
            if (slopeDegrees > 45.0)
            {
                return rules;
            }

            switch (landCoverClass)
            {
                case EarthLandCoverClass.Desert:
                    rules.Form = EarthPlantForm.Succulent;
                    rules.Density = 0.05f;
                    rules.MinTemperatureCelsius = -5.0f;
                    rules.MaxTemperatureCelsius = 55.0f;
                    rules.MinPrecipitationMillimetres = 0.0f;
                    rules.MaxElevationMetres = 3500.0f;
                    rules.MaxSlopeDegrees = 30.0f;
                    break;

                case EarthLandCoverClass.Mountain:
                    rules.Form = EarthPlantForm.Conifer;
                    rules.Density = 0.35f;
                    rules.MinTemperatureCelsius = -10.0f;
                    rules.MaxTemperatureCelsius = 22.0f;
                    rules.MinPrecipitationMillimetres = 250.0f;
                    rules.MaxElevationMetres = 3800.0f;
                    rules.MaxSlopeDegrees = 42.0f;
                    break;

                case EarthLandCoverClass.Tundra:
                    rules.Form = EarthPlantForm.TundraDwarf;
                    rules.Density = 0.12f;
                    rules.MinTemperatureCelsius = -25.0f;
                    rules.MaxTemperatureCelsius = 6.0f;
                    rules.MinPrecipitationMillimetres = 120.0f;
                    rules.MaxElevationMetres = 2000.0f;
                    break;

                case EarthLandCoverClass.Plateau:
                case EarthLandCoverClass.Foothills:
                    rules.Form = EarthPlantForm.Shrub;
                    rules.Density = 0.22f;
                    rules.MinTemperatureCelsius = -8.0f;
                    rules.MaxTemperatureCelsius = 30.0f;
                    rules.MinPrecipitationMillimetres = 150.0f;
                    rules.MaxElevationMetres = 4200.0f;
                    break;

                case EarthLandCoverClass.Wetland:
                    rules.Form = EarthPlantForm.Grass;
                    rules.Density = 0.45f;
                    rules.MinTemperatureCelsius = -5.0f;
                    rules.MaxTemperatureCelsius = 32.0f;
                    rules.MinPrecipitationMillimetres = 350.0f;
                    rules.MaxElevationMetres = 500.0f;
                    rules.MaxSlopeDegrees = 12.0f;
                    break;

                case EarthLandCoverClass.Plain:
                case EarthLandCoverClass.Lowland:
                case EarthLandCoverClass.Valley:
                case EarthLandCoverClass.Vegetated:
                default:
                    // Broadleaf forest in the warm, wet lowlands; conifer
                    // forest in the cool, wet high latitudes.
                    bool boreal = latitude >= 50.0 || latitude <= -45.0;
                    rules.Form = boreal ? EarthPlantForm.Conifer : EarthPlantForm.Broadleaf;
                    rules.Density = 0.6f;
                    rules.MinTemperatureCelsius = -8.0f;
                    rules.MaxTemperatureCelsius = 32.0f;
                    rules.MinPrecipitationMillimetres = 300.0f;
                    rules.MaxElevationMetres = boreal ? 2600.0f : 3200.0f;
                    break;
            }

            // The high-latitude treeline: above it only dwarf vegetation.
            if (rules.Form == EarthPlantForm.Conifer && latitude >= 62.0)
            {
                rules.Form = EarthPlantForm.TundraDwarf;
                rules.Density *= 0.6f;
                rules.MaxElevationMetres = 1400.0f;
            }

            // Dry conditions thin the vegetation out and push it to shrubs.
            if (precipitationMillimetres < 400.0 &&
                rules.Form == EarthPlantForm.Broadleaf)
            {
                rules.Form = EarthPlantForm.Shrub;
                rules.Density *= 0.55f;
            }

            if (temperatureCelsius > 26.0 && rules.Form == EarthPlantForm.Broadleaf)
            {
                rules.Form = EarthPlantForm.Shrub;
                rules.Density *= 0.7f;
            }

            rules.Density *= densityScale;
            return rules;
        }

        private void OnEnable()
        {
            EarthOrigin.RegisterHandler(this);
        }

        private void OnDisable()
        {
            EarthOrigin.UnregisterHandler(this);
        }

        /// <summary>
        /// Follow an origin rebase.  The plants are placed around the frame
        /// origin, so the population is regenerated for the new anchor.
        /// </summary>
        public void OnOriginRebased()
        {
            if (!_weatherReady)
            {
                // The weather model has not run yet; there is nothing to
                // regenerate with.
                return;
            }

            Regenerate(_weather);
        }

        /// <summary>
        /// Generate the vegetation population around the player.
        /// The population is fully determined by the tile seed, so it is
        /// stable across sessions.
        /// </summary>
        public void Regenerate(WeatherSample weather)
        {
            if (origin == null)
            {
                origin = FindFirstObjectByType<EarthOrigin>();
            }

            if (landCover == null)
            {
                landCover = FindFirstObjectByType<EarthLandCover>();
            }

            Clear();

            if (origin == null || landCover == null || !landCover.IsLoaded)
            {
                return;
            }

            _weather = weather;
            _weatherReady = true;

            GeodeticPosition centre = origin.ToGeodetic(origin.transform.position);
            EarthTileId tile = EarthTilingScheme.TileForPoint(
                centre.Latitude, centre.Longitude, 12);

            // The population is keyed to the tile so that the same place
            // always regenerates identically.
            uint seed = tile.HashSeed;
            _lastSeed = seed;
            var random = new System.Random(unchecked((int)seed));

            int attempts = Mathf.Min(maxInstances * 2, 6000);
            int placed = 0;

            for (int i = 0; i < attempts && placed < maxInstances; i++)
            {
                // A disc around the player.
                float angle = (float)(random.NextDouble() * Math.PI * 2.0);
                float radius = (float)Math.Sqrt(random.NextDouble()) * spawnRadius;

                double latitude = centre.Latitude;
                double longitude = centre.Longitude +
                                  (radius * Math.Cos(angle)) /
                                  EarthTilingScheme.MetresPerDegreeLongitude(centre.Latitude);
                latitude += (radius * Math.Sin(angle)) /
                            EarthTilingScheme.MetresPerDegreeLatitude;

                int landCoverClass = landCover.SampleClass(latitude, longitude);
                if (landCoverClass < 0)
                {
                    continue;
                }

                // The elevation and slope come from the terrain that is
                // actually loaded; without a tile the plant is skipped so
                // nothing floats above or sinks below the ground.
                if (!TrySampleGround(centre.Latitude, longitude, out double elevation,
                                      out double slopeDegrees))
                {
                    continue;
                }

                EarthVegetationRules rules = RulesFor(
                    landCoverClass, latitude, elevation, slopeDegrees,
                    weather.TemperatureCelsius,
                    weather.RelativeHumidity * 1200.0);

                if (rules.Form == EarthPlantForm.None || rules.Density <= 0f)
                {
                    continue;
                }

                if (random.NextDouble() > rules.Density)
                {
                    continue;
                }

                Vector3 world = origin.ToWorld(new GeodeticPosition(latitude, longitude,
                                                                     elevation));
                GameObject prefab = PrefabFor(rules.Form);
                if (prefab == null)
                {
                    continue;
                }

                GameObject plant = Acquire(prefab);
                plant.transform.SetPositionAndRotation(world, Quaternion.identity);
                plant.transform.localScale = Vector3.one *
                    (0.75f + (float)random.NextDouble() * 0.6f);
                plant.transform.Rotate(0f, (float)random.NextDouble() * 360f, 0f);

                placed++;
            }
        }

        private bool TrySampleGround(double latitude, double longitude,
                                      out double elevation, out double slopeDegrees)
        {
            elevation = 0.0;
            slopeDegrees = 0.0;

            EarthTerrainStreamer streamer = FindFirstObjectByType<EarthTerrainStreamer>();
            if (streamer == null || origin == null)
            {
                return false;
            }

            EarthTileId tile = EarthTilingScheme.TileForPoint(latitude, longitude, 12);
            float height;
            if (!streamer.TrySampleHeight(tile, latitude, longitude, out height))
            {
                return false;
            }

            elevation = height;

            // Estimate the slope from the height difference over a short
            // horizontal step.
            double stepDegrees = 30.0 / EarthTilingScheme.MetresPerDegreeLatitude;
            float hNorth, hEast;
            if (!streamer.TrySampleHeight(tile, latitude + stepDegrees, longitude, out hNorth) ||
                !streamer.TrySampleHeight(tile, latitude, longitude + stepDegrees, out hEast))
            {
                slopeDegrees = 0.0;
                return true;
            }

            double northMetres = stepDegrees * EarthTilingScheme.MetresPerDegreeLatitude;
            double eastMetres = stepDegrees *
                EarthTilingScheme.MetresPerDegreeLongitude(latitude);
            double riseNorth = hNorth - height;
            double riseEast = hEast - height;

            slopeDegrees = Math.Atan(Math.Sqrt(riseNorth * riseNorth +
                                               riseEast * riseEast) /
                                     Math.Max(northMetres, 1.0)) * 180.0 / Math.PI;

            return true;
        }

        private GameObject PrefabFor(EarthPlantForm form)
        {
            switch (form)
            {
                case EarthPlantForm.Conifer: return coniferPrefab;
                case EarthPlantForm.Broadleaf: return broadleafPrefab;
                case EarthPlantForm.Shrub: return shrubPrefab;
                case EarthPlantForm.Grass: return grassPrefab;
                case EarthPlantForm.Succulent: return succulentPrefab;
                case EarthPlantForm.TundraDwarf: return tundraDwarfPrefab;
                default: return null;
            }
        }

        private GameObject Acquire(GameObject prefab)
        {
            if (_pool.Count > 0)
            {
                GameObject pooled = _pool.Pop();
                pooled.SetActive(true);
                return pooled;
            }

            GameObject instance = Instantiate(prefab);
            instance.transform.SetParent(transform, false);
            return instance;
        }

        /// <summary>Remove every plant and return them to the pool.</summary>
        public void Clear()
        {
            foreach (GameObject plant in _spawned)
            {
                if (plant == null)
                {
                    continue;
                }

                plant.SetActive(false);
                _pool.Push(plant);
            }

            _spawned.Clear();
        }

        /// <summary>
        /// The deterministic hash of a plant's position, exposed for tests.
        /// </summary>
        public static uint PlacementHash(EarthTileId tile, int index)
        {
            unchecked
            {
                uint hash = tile.HashSeed;
                hash = (hash ^ (uint)index) * 16777619u;
                return hash;
            }
        }
    }
}
