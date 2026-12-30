// EARTH - in-game heads-up display.
//
// Shows the compass, the authoritative coordinates, the elevation, the local
// time and the weather, plus the buttons that open the globe, the settings
// and the data-quality view.
//
// Every element is toggleable from the settings, and the coordinate readout
// can be hidden entirely for a clean screenshot.

using System;
using UnityEngine;
using UnityEngine.UI;
using EARTH.Gameplay;
using EARTH.Geospatial;
using EARTH.Weather;

namespace EARTH.UI
{
    /// <summary>The heads-up display.</summary>
    public sealed class EarthHUD : MonoBehaviour
    {
        [Header("Text elements")]
        [SerializeField] private Text coordinateText;
        [SerializeField] private Text compassText;
        [SerializeField] private Text weatherText;
        [SerializeField] private Text timeText;
        [SerializeField] private Text dataQualityText;

        [Header("Groups")]
        [SerializeField] private GameObject coordinateGroup;
        [SerializeField] private GameObject weatherGroup;

        private EarthOrigin _origin;
        private EarthSkySystem _sky;
        private EarthDataCatalog _catalog;
        private ThirdPersonCameraRig _cameraRig;

        private float _updateTimer;

        private void Awake()
        {
            _origin = FindFirstObjectByType<EarthOrigin>();
            _sky = FindFirstObjectByType<EarthSkySystem>();
            _catalog = EarthDataCatalog.Instance;
            _cameraRig = FindFirstObjectByType<ThirdPersonCameraRig>();
        }

        private void Start()
        {
            ApplySettings();
        }

        /// <summary>Apply the persisted visibility settings.</summary>
        public void ApplySettings()
        {
            if (coordinateGroup != null)
            {
                coordinateGroup.SetActive(EarthSettings.ShowCoordinates);
            }

            if (weatherGroup != null)
            {
                weatherGroup.SetActive(EarthSettings.ShowWeatherPanel);
            }
        }

        private void Update()
        {
            _updateTimer += Time.unscaledDeltaTime;
            if (_updateTimer < 0.2f)
            {
                return;
            }

            _updateTimer = 0f;

            if (_origin == null)
            {
                _origin = FindFirstObjectByType<EarthOrigin>();
                if (_origin == null)
                {
                    return;
                }
            }

            GeodeticPosition position = _origin.ToGeodetic(
                _origin.transform.position + Vector3.up * 1.6f);

            if (coordinateText != null)
            {
                string latitude = FormatDegrees(position.Latitude, "N", "S");
                string longitude = FormatDegrees(position.Longitude, "E", "W");
                coordinateText.text =
                    $"{latitude}  {longitude}\n" +
                    $"{position.Height:F1} m";
            }

            if (compassText != null)
            {
                float yaw = _cameraRig != null ? _cameraRig.transform.eulerAngles.y : 0f;
                compassText.text = CompassLabel(yaw);
            }

            if (timeText != null)
            {
                DateTime now = _sky != null ? _sky.SimulatedUtc : DateTime.UtcNow;
                timeText.text = now.ToString("HH:mm") + " UTC";
            }

            if (weatherText != null)
            {
                WeatherSample sample = EarthWeatherModel.Evaluate(
                    position.Latitude, position.Longitude,
                    _sky != null ? _sky.SimulatedUtc : DateTime.UtcNow);

                string precipitation = sample.Precipitation ? "precipitation" : "dry";
                weatherText.text =
                    $"{sample.TemperatureCelsius:F0} C\n" +
                    $"wind {sample.WindSpeedMetresPerSecond:F0} m/s\n" +
                    $"cloud {sample.CloudCover * 100:F0}%\n" +
                    $"{precipitation}\n" +
                    "(climatology - offline)";
            }

            if (dataQualityText != null)
            {
                dataQualityText.text = _catalog != null
                    ? _catalog.DescribeCoverage(position.Latitude, position.Longitude)
                    : string.Empty;
            }
        }

        /// <summary>Format a signed degree as degrees, minutes and a hemisphere.</summary>
        public static string FormatDegrees(double value, string positive, string negative)
        {
            string hemisphere = value >= 0.0 ? positive : negative;
            double absolute = Math.Abs(value);
            int degrees = (int)absolute;
            double minutes = (absolute - degrees) * 60.0;

            return $"{degrees:D3}° {minutes:F2}' {hemisphere}";
        }

        /// <summary>Convert a yaw in degrees into a compass label.</summary>
        public static string CompassLabel(float yawDegrees)
        {
            float normalised = Mathf.Repeat(yawDegrees, 360f);
            string[] points = { "N", "NE", "E", "SE", "S", "SW", "W", "NW" };
            int index = Mathf.RoundToInt(normalised / 45f) % 8;
            return $"{points[index]}  {normalised:F0}°";
        }
    }
}
