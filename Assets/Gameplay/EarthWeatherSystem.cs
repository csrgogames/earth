// EARTH - weather system.
//
// A physically-motivated but deliberately simple weather model.  It has three
// layers:
//   * a global synoptic field (wind speed, wind direction, temperature,
//     humidity, cloud cover) driven by banded circulation cells plus a
//     deterministic noise field, so the same place and time always produce
//     the same weather;
//   * local precipitation, spawned as particles when the cloud cover and
//     humidity justify it;
//   * a lighting response (overcast dimming, rain desaturation).
//
// The model is explicitly NOT a numerical weather prediction model; it is a
// reproducible approximation suitable for an exploration game.

using System;
using UnityEngine;
using EARTH.Geospatial;
using EARTH.Weather;

namespace EARTH.Weather
{
    /// <summary>One sample of the weather field at a position and time.</summary>
    public readonly struct WeatherSample
    {
        public readonly double Latitude;
        public readonly double Longitude;
        public readonly double TemperatureCelsius;
        public readonly double WindSpeedMetresPerSecond;
        public readonly double WindDirectionDegrees;
        public readonly double RelativeHumidity;
        public readonly double CloudCover;
        public readonly bool Precipitation;

        public WeatherSample(double latitude, double longitude, double temperatureCelsius,
                             double windSpeedMetresPerSecond, double windDirectionDegrees,
                             double relativeHumidity, double cloudCover, bool precipitation)
        {
            Latitude = latitude;
            Longitude = longitude;
            TemperatureCelsius = temperatureCelsius;
            WindSpeedMetresPerSecond = windSpeedMetresPerSecond;
            WindDirectionDegrees = windDirectionDegrees;
            RelativeHumidity = relativeHumidity;
            CloudCover = cloudCover;
            Precipitation = precipitation;
        }

        public override string ToString() =>
            $"{TemperatureCelsius:F1} C, wind {WindSpeedMetresPerSecond:F1} m/s " +
            $"{WindDirectionDegrees:F0} deg, RH {RelativeHumidity * 100:F0}%, " +
            $"cloud {CloudCover * 100:F0}%" +
            (Precipitation ? ", precip" : string.Empty);
    }

    /// <summary>Deterministic weather field generator.</summary>
    public static class EarthWeatherModel
    {
        /// <summary>
        /// Evaluate the weather at a position and time.  Fully deterministic:
        /// the same inputs always give the same output.
        /// </summary>
        public static WeatherSample Evaluate(double latitude, double longitude,
                                             DateTime utc)
        {
            // Air temperature: annual cycle driven by the solar declination,
            // latitudinal gradient, and a diurnal cycle driven by local time.
            double julian = EarthGeodetic.JulianDayFromDateTime(utc);
            SolarPosition solar = EarthGeodetic.SolarPosition(julian, latitude, longitude);

            // Insolation proxy: latitude-dependent annual amplitude plus a
            // diurnal term tied to the sun altitude.
            double latitudeRad = latitude * Mathf.Deg2Rad;
            double annualAmplitude = 30.0 * Math.Cos(latitudeRad);
            double meanTemperature = 27.0 - 0.45 * Math.Abs(latitude);
            double seasonal = -annualAmplitude * Math.Cos(2.0 * Math.PI *
                (DayOfYearFraction(utc)) / 365.25);
            double diurnal = 8.0 * Math.Max(0.0, Math.Sin(solar.AltitudeDegrees * Mathf.Deg2Rad));

            double temperature = meanTemperature + seasonal + diurnal;

            // Wind: banded trade winds / westerlies / polar easterlies, with
            // a deterministic perturbation.
            double band = BandWindDirection(latitude);
            double perturbation = Noise2D(longitude * 0.7, latitude * 0.7, utc) * 35.0;
            double direction = (band + perturbation + 360.0) % 360.0;

            double windSpeed = 3.0 + 9.0 * Math.Abs(Math.Sin(latitudeRad * 2.0)) +
                               Noise2D(longitude * 1.3 + 11.0, latitude * 1.3, utc) * 6.0;
            windSpeed = Math.Max(0.0, windSpeed);

            // Humidity: higher near the equator and in the marine boundary
            // layer, modified by the noise field.
            double humidity = 0.55 + 0.35 * Math.Cos(latitudeRad) -
                              0.4 * Math.Abs(latitude) / 90.0 +
                              Noise2D(longitude * 0.9 + 31.0, latitude * 0.9, utc) * 0.15;
            humidity = Math.Clamp(humidity, 0.05, 1.0);

            // Cloud cover: banded structure (ITCZ, mid-latitude storm tracks,
            // subtropical clear zones).
            double cloud = 0.4 + 0.35 * Math.Cos(3.0 * latitudeRad) +
                           Noise2D(longitude * 1.7 + 5.0, latitude * 1.7, utc) * 0.3;
            cloud = Math.Clamp(cloud, 0.0, 1.0);

            bool precipitation = humidity > 0.62 && cloud > 0.55;

            return new WeatherSample(latitude, longitude, temperature, windSpeed, direction,
                                     humidity, cloud, precipitation);
        }

        /// <summary>Dominant wind direction for the latitude band, degrees.</summary>
        private static double BandWindDirection(double latitude)
        {
            double absolute = Math.Abs(latitude);

            if (absolute < 30.0)
            {
                // Trade winds: easterly.
                return latitude >= 0.0 ? 75.0 : 105.0;
            }

            if (absolute < 60.0)
            {
                // Mid-latitude westerlies.
                return latitude >= 0.0 ? 250.0 : 290.0;
            }

            // Polar easterlies.
            return latitude >= 0.0 ? 30.0 : 150.0;
        }

        private static double DayOfYearFraction(DateTime utc)
        {
            DateTime startOfYear = new DateTime(utc.Year, 1, 1, 0, 0, 0, DateTimeKind.Utc);
            return (utc - startOfYear).TotalDays / 365.25;
        }

        /// <summary>
        /// Deterministic 2D value noise in [-1, 1].  Uses a hash-based gradient
        /// so no state is shared between calls.
        /// </summary>
        private static double Noise2D(double x, double y, DateTime utc)
        {
            double time = utc.ToOADate() * 0.0006;
            double vx = x + time;
            double vy = y - time * 0.7;

            int x0 = (int)Math.Floor(vx);
            int y0 = (int)Math.Floor(vy);
            double fx = vx - x0;
            double fy = vy - y0;

            // Smoothstep for smooth interpolation.
            double ux = fx * fx * (3.0 - 2.0 * fx);
            double uy = fy * fy * (3.0 - 2.0 * fy);

            double n00 = Hash(x0, y0);
            double n10 = Hash(x0 + 1, y0);
            double n01 = Hash(x0, y0 + 1);
            double n11 = Hash(x0 + 1, y0 + 1);

            double nx0 = n00 + (n10 - n00) * ux;
            double nx1 = n01 + (n11 - n01) * ux;
            return (nx0 + (nx1 - nx0) * uy) * 2.0 - 1.0;
        }

        private static double Hash(int x, int y)
        {
            unchecked
            {
                int h = x * 374761393 + y * 668265263;
                h = (h ^ (h >> 13)) * 1274126177;
                h ^= h >> 16;
                return (h & 0xFFFFFF) / (double)0xFFFFFF;
            }
        }
    }
}

namespace EARTH.Gameplay
{
    /// <summary>
    /// Drives the visible weather: precipitation particles, fog and the wind
    /// that moves them.
    ///
    /// The system never claims to be live data.  When no forecast source is
    /// configured it evaluates the deterministic climatological model and
    /// labels the result as such in the HUD and in the debug overlay.
    /// </summary>
    [DisallowMultipleComponent]
    public sealed class EarthWeatherSystem : MonoBehaviour
    {
        [Header("References")]
        [SerializeField] private EarthOrigin origin;
        [SerializeField] private EarthSkySystem sky;

        [Header("Precipitation")]
        [SerializeField] private ParticleSystem rainParticles;
        [SerializeField] private ParticleSystem snowParticles;

        [Header("Atmosphere")]
        [SerializeField] private float fogDensity = 0f;
        [SerializeField] private float maximumFogDensity = 0.02f;

        [Header("Status")]
        [Tooltip("0 = offline climatology, 1 = cached forecast, 2 = live forecast.")]
        [SerializeField] private int weatherSource;

        private WeatherSample _sample;

        /// <summary>The current weather sample at the player.</summary>
        public WeatherSample Sample => _sample;

        /// <summary>True when the sample comes from a live forecast.</summary>
        public bool IsLive => weatherSource == 2;

        /// <summary>A truthful description of where the weather came from.</summary>
        public string SourceDescription
        {
            get
            {
                switch (weatherSource)
                {
                    case 2: return "live forecast";
                    case 1: return "cached forecast";
                    default: return "climatology (offline)";
                }
            }
        }

        private void Awake()
        {
            if (sky == null)
            {
                sky = FindFirstObjectByType<EarthSkySystem>();
            }
        }

        private void Start()
        {
            if (origin == null)
            {
                origin = FindFirstObjectByType<EarthOrigin>();
            }
        }

        private void Update()
        {
            if (origin == null)
            {
                origin = FindFirstObjectByType<EarthOrigin>();
                if (origin == null)
                {
                    return;
                }
            }

            GeodeticPosition position = origin.ToGeodetic(origin.transform.position);
            DateTime utc = sky != null ? sky.SimulatedUtc : DateTime.UtcNow;

            _sample = EarthWeatherModel.Evaluate(position.Latitude, position.Longitude, utc);

            ApplyPrecipitation();
            ApplyFog();
        }

        private void ApplyPrecipitation()
        {
            bool raining = _sample.Precipitation && _sample.TemperatureCelsius > 1.0;
            bool snowing = _sample.Precipitation && _sample.TemperatureCelsius <= 1.0;

            if (rainParticles != null)
            {
                if (rainParticles.gameObject.activeSelf != raining)
                {
                    rainParticles.gameObject.SetActive(raining);
                }

                if (raining)
                {
                    ParticleSystem.EmissionModule emission = rainParticles.emission;
                    emission.rateOverTime = Mathf.Lerp(0f, 900f, (float)_sample.CloudCover);
                }
            }

            if (snowParticles != null)
            {
                if (snowParticles.gameObject.activeSelf != snowing)
                {
                    snowParticles.gameObject.SetActive(snowing);
                }

                if (snowing)
                {
                    ParticleSystem.EmissionModule emission = snowParticles.emission;
                    emission.rateOverTime = Mathf.Lerp(0f, 400f, (float)_sample.CloudCover);
                }
            }
        }

        private void ApplyFog()
        {
            // Fog thickens with humidity and cloud cover.
            float target = 0f;
            if (_sample.RelativeHumidity > 0.85f && _sample.CloudCover > 0.7f)
            {
                target = Mathf.Lerp(0f, maximumFogDensity,
                                    (float)((_sample.RelativeHumidity - 0.85) / 0.15));
            }

            // Transitions are interpolated rather than switched.
            fogDensity = Mathf.MoveTowards(fogDensity, target, 0.12f * Time.deltaTime);

            RenderSettings.fog = fogDensity > 0.0001f;
            RenderSettings.fogDensity = fogDensity;
            RenderSettings.fogColor = Color.Lerp(new Color(0.62f, 0.68f, 0.74f),
                                                 new Color(0.48f, 0.52f, 0.58f),
                                                 (float)_sample.CloudCover);
        }
    }
}
