// EARTH - crash reporter.
//
// Writes a small log file into the application's private storage:
// one startup marker (platform, graphics device) and every error or
// exception Unity reports, flushed to disk as it happens.  When a
// device build dies on launch, the presence or absence of the marker
// separates "native code never got control" (no marker) from a
// managed exception (marker plus the exception below it), and the
// file can be read back over USB from
// Android/data/com.csrgo.earth/files/earth-crash.log.

using System;
using System.IO;
using UnityEngine;

namespace EARTH.Geospatial
{
    /// <summary>Persists startup and error lines for post-mortem reading.</summary>
    public static class EarthCrashReporter
    {
        private static readonly object Gate = new object();
        private static bool _installed;

        /// <summary>The full path of the crash log file.</summary>
        public static string LogPath =>
            Path.Combine(Application.persistentDataPath, "earth-crash.log");

        [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.BeforeSceneLoad)]
        private static void Install()
        {
            if (_installed)
            {
                return;
            }

            _installed = true;
            try
            {
                Application.logMessageReceivedThreaded += HandleLog;
                Append(
                    $"EARTH startup: platform={Application.platform} " +
                    $"unity={Application.unityVersion} " +
                    $"graphics={SystemInfo.graphicsDeviceType} " +
                    $"device={SystemInfo.graphicsDeviceName} " +
                    $"graphicsMemoryMb={SystemInfo.graphicsMemorySize}");
            }
            catch (Exception exception)
            {
                Debug.LogWarning(
                    $"EARTH: crash reporter could not start: {exception.Message}");
            }
        }

        private static void HandleLog(
            string condition, string stackTrace, LogType type)
        {
            if (type != LogType.Error && type != LogType.Exception &&
                type != LogType.Assert)
            {
                return;
            }

            Append($"[{type}] {condition}\n{stackTrace}");
        }

        private static void Append(string text)
        {
            lock (Gate)
            {
                try
                {
                    string path = LogPath;
                    string directory = Path.GetDirectoryName(path);
                    if (!string.IsNullOrEmpty(directory))
                    {
                        Directory.CreateDirectory(directory);
                    }

                    File.AppendAllText(
                        path,
                        $"[{DateTime.UtcNow:O}] {text}\n---\n");
                }
                catch (Exception)
                {
                    // The reporter must never become the crash.
                }
            }
        }
    }
}
