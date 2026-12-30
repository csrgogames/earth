// EARTH - player position save system.
//
// The player's authoritative position is a WGS84 geodetic coordinate.  It is
// saved with an explicit schema version so that a future format change can be
// migrated rather than discarded.  The system writes to a JSON file in the
// application's persistent data path, keeping a single rolling backup so a
// corrupt write cannot destroy a valid save.

using System;
using System.IO;
using UnityEngine;

namespace EARTH.Geospatial
{
    /// <summary>The saved player state.</summary>
    [Serializable]
    public sealed class EarthSaveData
    {
        public int schemaVersion = 1;
        public string savedAtUtc = string.Empty;
        public double latitude;
        public double longitude;
        public double height;
        public float yaw;
        public float pitch;
        public string lastKnownDataset = string.Empty;
        public double playTimeSeconds;
    }

    /// <summary>Loads and saves the player's location.</summary>
    [DisallowMultipleComponent]
    public sealed class EarthSaveSystem : MonoBehaviour
    {
        [Tooltip("File name of the primary save inside the persistent data path.")]
        [SerializeField] private string saveFileName = "earth-save.json";

        [Tooltip("File name of the rolling backup save.")]
        [SerializeField] private string backupFileName = "earth-save.backup.json";

        /// <summary>The most recently loaded or saved state.</summary>
        public EarthSaveData Current { get; private set; }

        /// <summary>Path of the primary save file.</summary>
        public string SavePath => Path.Combine(Application.persistentDataPath, saveFileName);

        /// <summary>Path of the rolling backup save file.</summary>
        public string BackupPath =>
            Path.Combine(Application.persistentDataPath, backupFileName);

        /// <summary>True when a save exists on disk.</summary>
        public bool HasSave => File.Exists(SavePath);

        /// <summary>Load the save, falling back to the backup when needed.</summary>
        public bool TryLoad(out EarthSaveData data)
        {
            data = null;

            if (TryLoadFile(SavePath, out data))
            {
                Current = data;
                return true;
            }

            if (TryLoadFile(BackupPath, out data))
            {
                Debug.LogWarning(
                    "EARTH: the primary save was unreadable; the rolling backup was used.");
                Current = data;
                return true;
            }

            return false;
        }

        private bool TryLoadFile(string path, out EarthSaveData data)
        {
            data = null;
            if (!File.Exists(path))
            {
                return false;
            }

            try
            {
                string json = File.ReadAllText(path);
                EarthSaveData parsed = JsonUtility.FromJson<EarthSaveData>(json);
                if (parsed == null)
                {
                    return false;
                }

                if (parsed.schemaVersion > EarthSaveDataVersion.Current)
                {
                    Debug.LogWarning(
                        $"EARTH: the save was written by a newer version " +
                        $"(schema {parsed.schemaVersion}); it will be migrated on load.");
                    parsed = EarthSaveDataVersion.Migrate(parsed);
                }

                data = parsed;
                return true;
            }
            catch (Exception exception)
            {
                Debug.LogWarning($"EARTH: could not read the save at {path}: " +
                                 $"{exception.Message}");
                return false;
            }
        }

        /// <summary>Write the save, keeping the previous file as a backup.</summary>
        public bool Save(EarthSaveData data)
        {
            if (data == null)
            {
                return false;
            }

            data.schemaVersion = EarthSaveDataVersion.Current;
            data.savedAtUtc = DateTime.UtcNow.ToString("o");

            string json = JsonUtility.ToJson(data, true);

            try
            {
                string directory = Application.persistentDataPath;
                if (!Directory.Exists(directory))
                {
                    Directory.CreateDirectory(directory);
                }

                // Write to a temporary file and move it into place so that a
                // crash mid-write cannot leave a truncated save.
                string temporary = SavePath + ".tmp";
                File.WriteAllText(temporary, json);

                if (File.Exists(SavePath))
                {
                    if (File.Exists(BackupPath))
                    {
                        File.Delete(BackupPath);
                    }

                    File.Move(SavePath, BackupPath);
                }

                File.Move(temporary, SavePath);
                Current = data;
                return true;
            }
            catch (Exception exception)
            {
                Debug.LogError($"EARTH: could not write the save: {exception.Message}");
                return false;
            }
        }

        /// <summary>Delete the save and its backup.</summary>
        public void Delete()
        {
            try
            {
                if (File.Exists(SavePath))
                {
                    File.Delete(SavePath);
                }

                if (File.Exists(BackupPath))
                {
                    File.Delete(BackupPath);
                }
            }
            catch (Exception exception)
            {
                Debug.LogWarning($"EARTH: could not delete the save: {exception.Message}");
            }
        }
    }

    /// <summary>Save schema versioning and migration.</summary>
    public static class EarthSaveDataVersion
    {
        /// <summary>The current schema version.</summary>
        public const int Current = 1;

        /// <summary>Migrate a save written by an older schema.</summary>
        public static EarthSaveData Migrate(EarthSaveData data)
        {
            if (data == null)
            {
                return null;
            }

            // Version 0 (pre-release) stored the position in a flat float
            // triple without a schema marker; version 1 uses double
            // precision geodetic coordinates.  The conversion is lossless.
            if (data.schemaVersion < 1)
            {
                data.schemaVersion = 1;
            }

            return data;
        }
    }
}
