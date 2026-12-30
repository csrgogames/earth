// EARTH - persistent player settings.
//
// Settings are stored in PlayerPrefs under a namespaced key so that the
// in-app updater's data-save migration rules can be applied independently of
// the application binary.

using System;
using System.Globalization;
using UnityEngine;

namespace EARTH.Geospatial
{
    /// <summary>Persistent settings for the EARTH client.</summary>
    public static class EarthSettings
    {
        private const string Prefix = "earth.";

        /// <summary>Schema version of the saved settings block.</summary>
        public const int SchemaVersion = 1;

        /// <summary>Read an integer setting.</summary>
        public static int GetInt(string key, int fallback)
        {
            string name = Prefix + key;
            if (!PlayerPrefs.HasKey(name))
            {
                return fallback;
            }

            return PlayerPrefs.GetInt(name, fallback);
        }

        /// <summary>Write an integer setting.</summary>
        public static void SetInt(string key, int value)
        {
            PlayerPrefs.SetInt(Prefix + key, value);
            PlayerPrefs.Save();
        }

        /// <summary>Read a float setting.</summary>
        public static float GetFloat(string key, float fallback)
        {
            string name = Prefix + key;
            if (!PlayerPrefs.HasKey(name))
            {
                return fallback;
            }

            return PlayerPrefs.GetFloat(name, fallback);
        }

        /// <summary>Write a float setting.</summary>
        public static void SetFloat(string key, float value)
        {
            PlayerPrefs.SetFloat(Prefix + key, value);
            PlayerPrefs.Save();
        }

        /// <summary>Read a boolean setting.</summary>
        public static bool GetBool(string key, bool fallback)
        {
            string name = Prefix + key;
            if (!PlayerPrefs.HasKey(name))
            {
                return fallback;
            }

            return PlayerPrefs.GetInt(name, fallback ? 1 : 0) != 0;
        }

        /// <summary>Write a boolean setting.</summary>
        public static void SetBool(string key, bool value)
        {
            PlayerPrefs.SetInt(Prefix + key, value ? 1 : 0);
            PlayerPrefs.Save();
        }

        /// <summary>Read a string setting.</summary>
        public static string GetString(string key, string fallback)
        {
            string name = Prefix + key;
            if (!PlayerPrefs.HasKey(name))
            {
                return fallback;
            }

            return PlayerPrefs.GetString(name, fallback);
        }

        /// <summary>Write a string setting.</summary>
        public static void SetString(string key, string value)
        {
            PlayerPrefs.SetString(Prefix + key, value);
            PlayerPrefs.Save();
        }

        /// <summary>True when the player has moved the mouse to look around.</summary>
        public static bool InvertLookX => GetBool("look.invertX", false);

        /// <summary>True when the player has moved the mouse to look around.</summary>
        public static bool InvertLookY => GetBool("look.invertY", false);

        /// <summary>Camera look sensitivity multiplier.</summary>
        public static float LookSensitivity => GetFloat("look.sensitivity", 1f);

        /// <summary>Radius of the virtual joystick in pixels.</summary>
        public static float JoystickSize => GetFloat("controls.joystickSize", 120f);

        /// <summary>Opacity of the on-screen buttons.</summary>
        public static float ButtonOpacity => GetFloat("controls.buttonOpacity", 0.65f);

        /// <summary>True when the controls are laid out for a left-handed player.</summary>
        public static bool LeftHanded => GetBool("controls.leftHanded", false);

        /// <summary>True when the HUD shows the coordinate readout.</summary>
        public static bool ShowCoordinates => GetBool("hud.showCoordinates", true);

        /// <summary>True when the HUD shows the weather and time panel.</summary>
        public static bool ShowWeatherPanel => GetBool("hud.showWeather", true);

        /// <summary>True when the debug overlay is visible.</summary>
        public static bool ShowDebugOverlay => GetBool("hud.debugOverlay", false);

        /// <summary>True when the clock follows the device UTC clock.</summary>
        public static bool RealTimeClock => GetBool("time.realTime", true);

        /// <summary>Hours added to the simulated clock.</summary>
        public static float TimeOffsetHours => GetFloat("time.offsetHours", 0f);

        /// <summary>Weather source: 0 = offline climatology, 1 = cached forecast.</summary>
        public static int WeatherSource => GetInt("weather.source", 0);

        /// <summary>Only download data packs over Wi-Fi.</summary>
        public static bool WifiOnlyDownloads => GetBool("network.wifiOnly", true);

        /// <summary>Record the schema version of the saved settings.</summary>
        public static void StampSchemaVersion()
        {
            SetInt("settings.schemaVersion", SchemaVersion);
        }
    }
}
