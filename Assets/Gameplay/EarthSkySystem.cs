// EARTH - sky and sun system.
//
// The sun's position comes from the verified NOAA/Meeus solar algorithm in
// EarthGeodetic, evaluated for the player's real geodetic position and the
// device's UTC clock.  The resulting direction drives a skybox-style gradient,
// the directional light, and the ambient colour.
//
// Time of day can be overridden for testing and for the time-lapse feature.

using System;
using UnityEngine;
using EARTH.Geospatial;

namespace EARTH.Weather
{
    /// <summary>Drives the sky, sun and ambient lighting from real solar geometry.</summary>
    [DisallowMultipleComponent]
    public sealed class EarthSkySystem : MonoBehaviour
    {
        [Header("References")]
        [SerializeField] private Light sunLight;
        [SerializeField] private Camera skyCamera;

        [Header("Time control")]
        [SerializeField] private bool useDeviceClock = true;
        [SerializeField] private double timeOffsetHours;
        [SerializeField] private float timeScale = 1f;

        [Header("Sun light")]
        [SerializeField] private float sunIntensity = 1.35f;
        [SerializeField] private float ambientIntensity = 0.55f;
        [SerializeField] private Color dayAmbient = new Color(0.55f, 0.66f, 0.85f);
        [SerializeField] private Color nightAmbient = new Color(0.05f, 0.07f, 0.13f);

        private EarthOrigin _origin;
        private DateTime _simulatedUtc = DateTime.UtcNow;
        private double _accumulatedHours;

        /// <summary>The current simulated UTC time.</summary>
        public DateTime SimulatedUtc => _simulatedUtc;

        /// <summary>Altitude of the sun above the horizon, in degrees.</summary>
        public double SunAltitudeDegrees { get; private set; }

        /// <summary>Azimuth of the sun, degrees clockwise from north.</summary>
        public double SunAzimuthDegrees { get; private set; }

        /// <summary>Solar declination, in degrees.</summary>
        public double SunDeclinationDegrees { get; private set; }

        /// <summary>Equation of time, in minutes.</summary>
        public double EquationOfTimeMinutes { get; private set; }

        /// <summary>True when the sun is above the horizon.</summary>
        public bool IsDaylight => SunAltitudeDegrees > 0.0;

        private void Awake()
        {
            if (sunLight == null)
            {
                sunLight = FindFirstObjectByType<Light>();
            }

            if (skyCamera == null)
            {
                skyCamera = Camera.main;
            }
        }

        private void Start()
        {
            _origin = FindFirstObjectByType<EarthOrigin>();
        }

        /// <summary>Set the simulated time directly.</summary>
        public void SetSimulatedTime(DateTime utc)
        {
            _simulatedUtc = utc;
        }

        /// <summary>Advance the simulated clock by a number of hours.</summary>
        public void AdvanceHours(double hours)
        {
            _simulatedUtc = _simulatedUtc.AddHours(hours);
        }

        /// <summary>
        /// Set the time of day as a local fraction of the day, keeping the
        /// current date.  Used by the time-lapse slider.
        /// </summary>
        public void SetTimeOfDay(float fraction)
        {
            fraction = Mathf.Clamp01(fraction);
            _simulatedUtc = _simulatedUtc.Date.AddHours(fraction * 24.0);
        }

        private void Update()
        {
            if (_origin == null)
            {
                _origin = FindFirstObjectByType<EarthOrigin>();
                if (_origin == null)
                {
                    return;
                }
            }

            if (useDeviceClock)
            {
                _accumulatedHours += Time.deltaTime * timeScale / 3600.0;
                _simulatedUtc = DateTime.UtcNow.AddHours(timeOffsetHours + _accumulatedHours);
            }

            GeodeticPosition position = _origin.ToGeodetic(
                _origin.transform.position + Vector3.up * 2f);

            double julian = EarthGeodetic.JulianDayFromDateTime(_simulatedUtc);
            SolarPosition solar = EarthGeodetic.SolarPosition(julian, position.Latitude,
                                                              position.Longitude);

            SunAltitudeDegrees = solar.AltitudeDegrees;
            SunAzimuthDegrees = solar.AzimuthDegrees;
            SunDeclinationDegrees = solar.DeclinationDegrees;
            EquationOfTimeMinutes = solar.EquationOfTimeMinutes;

            ApplySun(solar);
        }

        private void ApplySun(SolarPosition solar)
        {
            if (sunLight == null)
            {
                return;
            }

            // Build the sun direction in the local ENU frame: azimuth is
            // measured clockwise from north, altitude above the horizon.
            double altitude = solar.AltitudeDegrees * Mathf.Deg2Rad;
            double azimuth = solar.AzimuthDegrees * Mathf.Deg2Rad;

            float x = Mathf.Sin((float)azimuth) * Mathf.Cos((float)altitude);
            float y = Mathf.Cos((float)azimuth) * Mathf.Cos((float)altitude);
            float z = Mathf.Sin((float)altitude);

            sunLight.transform.rotation = Quaternion.LookRotation(new Vector3(x, y, z),
                                                                 Vector3.up);

            // Fade the light through dawn and dusk so the transition is not
            // a hard step.
            float dayFactor = Mathf.Clamp01((float)((solar.AltitudeDegrees + 6.0) / 18.0));
            sunLight.intensity = sunIntensity * dayFactor;
            sunLight.color = Color.Lerp(new Color(1f, 0.62f, 0.38f), Color.white,
                                        Mathf.Clamp01((float)((solar.AltitudeDegrees + 2.0) / 10.0)));

            RenderSettings.ambientMode = UnityEngine.Rendering.AmbientMode.Trilight;
            RenderSettings.ambientSkyColor = Color.Lerp(nightAmbient, dayAmbient, dayFactor);
            RenderSettings.ambientEquatorColor = Color.Lerp(nightAmbient, dayAmbient,
                                                             dayFactor * 0.8f);
            RenderSettings.ambientGroundColor = Color.Lerp(nightAmbient * 0.6f,
                                                            dayAmbient * 0.5f, dayFactor);
            RenderSettings.ambientIntensity = ambientIntensity;
        }
    }
}
