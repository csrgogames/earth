// EARTH - asset bootstrap.
//
// The offline data packs are shipped inside the application package as a
// single archive.  On Android the StreamingAssets folder lives inside the
// APK, so it cannot be read with ordinary file APIs; the archive is
// therefore streamed out of the package and extracted into the
// application's private storage on the first launch.
//
// The extraction is versioned: when the archive changes the extracted data
// is replaced, so an update never leaves stale tiles behind.

using System;
using System.Collections;
using System.IO;
using System.IO.Compression;
using UnityEngine;
using UnityEngine.Networking;

namespace EARTH.Geospatial
{
    /// <summary>Prepares the offline data packs for use at runtime.</summary>
    [DisallowMultipleComponent]
    public sealed class EarthAssetBootstrap : MonoBehaviour
    {
        /// <summary>The name of the archive inside StreamingAssets.</summary>
        public const string ArchiveName = "earthdata.zip";

        /// <summary>The folders that the archive contains.</summary>
        public static readonly string[] PackFolders =
        {
            "terrain",
            "imagery",
            "hydrology",
            "landcover"
        };

        [Header("Options")]
        [Tooltip("Extract the archive before the game starts.")]
        [SerializeField] private bool extractOnStart = true;

        [Tooltip("Remove the extracted data when the archive changes.")]
        [SerializeField] private bool clearStaleData = true;

        private static EarthAssetBootstrap _instance;

        /// <summary>The directory that holds the extracted packs.</summary>
        public static string DataRoot => Path.Combine(Application.persistentDataPath, "earthdata");

        /// <summary>Raised when the bootstrap finished.</summary>
        public event Action<bool> Completed;

        /// <summary>True when the packs are ready to be used.</summary>
        public bool IsReady { get; private set; }

        /// <summary>Progress of the extraction, 0 to 1.</summary>
        public float Progress { get; private set; }

        /// <summary>True when the extraction failed.</summary>
        public bool Failed { get; private set; }

        /// <summary>A description of the last failure.</summary>
        public string ErrorMessage { get; private set; } = string.Empty;

        private void Awake()
        {
            if (_instance != null && _instance != this)
            {
                Destroy(gameObject);
                return;
            }

            _instance = this;
            DontDestroyOnLoad(gameObject);
        }

        private void Start()
        {
            if (extractOnStart)
            {
                StartCoroutine(Extract());
            }
            else
            {
                Complete(true);
            }
        }

        /// <summary>The path of a pack inside the extracted data root.</summary>
        public static string PackPath(string folder) => Path.Combine(DataRoot, folder);

        /// <summary>The path that a tile provider should use as its local root.</summary>
        public static string LocalRootFor(string folder) => PackPath(folder);

        /// <summary>The path of a file inside a pack.</summary>
        public static string PackFile(string folder, string relativePath) =>
            Path.Combine(PackPath(folder), relativePath);

        private void Complete(bool success)
        {
            IsReady = success;
            Failed = !success;
            if (success)
            {
                Progress = 1f;
            }

            Completed?.Invoke(success);
        }

        private IEnumerator Extract()
        {
            Directory.CreateDirectory(DataRoot);

            string archivePath = Path.Combine(Application.streamingAssetsPath, ArchiveName);
            string url = ToStreamingUrl(archivePath);

            // On the desktop and in the editor the archive can be read
            // directly; on Android it has to be streamed out of the package.
            byte[] archiveBytes = null;

            if (File.Exists(archivePath))
            {
                try
                {
                    archiveBytes = File.ReadAllBytes(archivePath);
                }
                catch (IOException exception)
                {
                    ErrorMessage = exception.Message;
                    Complete(false);
                    yield break;
                }
            }
            else
            {
                using UnityWebRequest request = UnityWebRequest.Get(url);
                request.timeout = 120;

                UnityWebRequestAsyncOperation operation = request.SendWebRequest();
                while (!operation.isDone)
                {
                    Progress = request.downloadProgress * 0.5f;
                    yield return null;
                }

                if (request.result != UnityWebRequest.Result.Success)
                {
                    ErrorMessage = $"the data archive could not be opened " +
                                   $"({request.responseCode}): {request.error}";
                    Complete(false);
                    yield break;
                }

                archiveBytes = request.downloadHandler.data;
            }

            // A marker records which archive the extracted data came from.
            string markerPath = Path.Combine(DataRoot, "archive.sha256");
            string archiveHash = ComputeHash(archiveBytes);
            bool stale = clearStaleData && File.Exists(markerPath);

            if (stale)
            {
                string previous = null;
                try
                {
                    previous = File.ReadAllText(markerPath).Trim();
                }
                catch (IOException)
                {
                    // Treat an unreadable marker as stale.
                }

                stale = previous != archiveHash;
            }

            if (stale)
            {
                foreach (string folder in PackFolders)
                {
                    string path = PackPath(folder);
                    if (Directory.Exists(path))
                    {
                        try
                        {
                            Directory.Delete(path, true);
                        }
                        catch (IOException exception)
                        {
                            ErrorMessage = exception.Message;
                        }
                    }
                }
            }

            Progress = 0.5f;

            if (!stale && AllFoldersPresent())
            {
                try
                {
                    File.WriteAllText(markerPath, archiveHash);
                }
                catch (IOException exception)
                {
                    ErrorMessage = exception.Message;
                }

                Complete(true);
                yield break;
            }

            using var stream = new MemoryStream(archiveBytes);
            using var archive = new ZipArchive(stream, ZipArchiveMode.Read);

            int total = archive.Entries.Count;
            int index = 0;

            foreach (ZipArchiveEntry entry in archive.Entries)
            {
                if (entry.FullName.EndsWith("/", StringComparison.Ordinal))
                {
                    continue;
                }

                // An entry that escapes the data root would let a tampered
                // archive write anywhere on the device, so the path is
                // checked before anything is written.
                if (!TryResolveTargetPath(entry.FullName, out string target))
                {
                    ErrorMessage = $"the archive contains an unsafe path " +
                                   $"('{entry.FullName}')";
                    Complete(false);
                    yield break;
                }

                Directory.CreateDirectory(Path.GetDirectoryName(target));

                try
                {
                    entry.ExtractToFile(target, true);
                }
                catch (IOException exception)
                {
                    ErrorMessage = $"{exception.Message} ({entry.FullName})";
                    Complete(false);
                    yield break;
                }
                catch (UnauthorizedAccessException exception)
                {
                    ErrorMessage = $"{exception.Message} ({entry.FullName})";
                    Complete(false);
                    yield break;
                }

                index++;
                if (index % 16 == 0)
                {
                    Progress = 0.5f + 0.5f * index / total;
                    yield return null;
                }
            }

            try
            {
                File.WriteAllText(markerPath, archiveHash);
            }
            catch (IOException exception)
            {
                ErrorMessage = exception.Message;
                Complete(false);
                yield break;
            }

            Complete(true);
        }

        /// <summary>
        /// Resolve the destination of an archive entry.
        /// The entry must stay inside the data root; a path that is absolute,
        /// that climbs out of the root with "..", or that names a different
        /// volume is rejected.
        /// </summary>
        public static bool TryResolveTargetPath(string entryName, out string target)
        {
            target = null;

            if (string.IsNullOrEmpty(entryName))
            {
                return false;
            }

            // An absolute path, a drive letter or a UNC path is never valid.
            if (entryName.StartsWith("/", StringComparison.Ordinal) ||
                entryName.StartsWith("\\", StringComparison.Ordinal) ||
                (entryName.Length > 1 && entryName[1] == ':'))
            {
                return false;
            }

            string root = Path.GetFullPath(DataRoot);

            // The separators are normalised so that a Windows-style path in
            // the archive cannot slip past the check.
            string normalised = entryName.Replace('\\', '/');

            string combined = Path.GetFullPath(Path.Combine(root, normalised));

            string rootWithSeparator = root.EndsWith(Path.DirectorySeparatorChar.ToString(),
                                                       StringComparison.Ordinal)
                ? root
                : root + Path.DirectorySeparatorChar;

            if (!combined.StartsWith(rootWithSeparator, StringComparison.Ordinal))
            {
                return false;
            }

            target = combined;
            return true;
        }

        private static bool AllFoldersPresent()
        {
            foreach (string folder in PackFolders)
            {
                if (!Directory.Exists(PackPath(folder)))
                {
                    return false;
                }
            }

            return true;
        }

        /// <summary>
        /// The URL that UnityWebRequest uses to read a StreamingAssets file.
        /// On Android this is a jar URL; elsewhere it is a plain path.
        /// </summary>
        public static string ToStreamingUrl(string path)
        {
            if (Application.platform == RuntimePlatform.Android)
            {
                return "jar:file://" + path;
            }

            return path;
        }

        private static string ComputeHash(byte[] data)
        {
            using var sha = System.Security.Cryptography.SHA256.Create();
            byte[] digest = sha.ComputeHash(data);
            var builder = new System.Text.StringBuilder(64);
            foreach (byte value in digest)
            {
                builder.Append(value.ToString("x2"));
            }

            return builder.ToString();
        }
    }
}
