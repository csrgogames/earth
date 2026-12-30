// EARTH - in-app updater.
//
// The installed client discovers a newer build from the official GitHub
// Releases feed, downloads it, verifies it against the trusted release
// manifest, and hands it to Android's package installer.
//
// The download goes through Android's own download provider, for two
// reasons.  The provider gives the client a `content://` URI that the
// package installer is allowed to read; a `file://` URI is refused from
// Android 7.0 onwards.  And the provider owns the file, so the client does
// not need the broad storage permissions that writing to the shared
// Downloads folder would require.
//
// The final approval is always the user's: Android shows its own install
// confirmation and the per-source "install unknown apps" setting governs
// whether the request is allowed at all.  The app never attempts to bypass
// that, and it never claims a silent install.

using System;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using UnityEngine;
using UnityEngine.Networking;

namespace EARTH.Update
{
    /// <summary>The state of the update flow.</summary>
    public enum EarthUpdateState
    {
        Idle,
        Checking,
        UpToDate,
        UpdateAvailable,
        Downloading,
        Verifying,
        ReadyToInstall,
        Installing,
        Failed,
        Cancelled
    }

    /// <summary>Discovers, downloads and verifies application updates.</summary>
    public sealed class EarthUpdateManager : MonoBehaviour
    {
        /// <summary>The application id.  It must never change once released.</summary>
        public const string ApplicationId = "com.csrgo.earth";

        /// <summary>The MIME type of an Android package.</summary>
        public const string ApkMimeType = "application/vnd.android.package-archive";

        [Header("Endpoints")]
        [Tooltip("URL of the release manifest on the GitHub release feed.")]
        [SerializeField] private string manifestUrl =
            "https://github.com/csrgogames/earth/releases/latest/download/release-manifest.json";

        [Tooltip("Hosts that a download URL may point at.")]
        [SerializeField] private string[] allowedHosts =
        {
            "github.com",
            "objects.githubusercontent.com",
            "release-assets.githubusercontent.com"
        };

        [Header("Behaviour")]
        [Tooltip("Check for updates automatically when the app starts.")]
        [SerializeField] private bool checkOnStart = true;

        [Tooltip("Check for updates automatically when the app is resumed.")]
        [SerializeField] private bool checkOnResume = true;

        private UnityWebRequest _request;
        private long _downloadId = -1;
        private string _downloadUri = string.Empty;

        /// <summary>The current state of the update flow.</summary>
        public EarthUpdateState State { get; private set; } = EarthUpdateState.Idle;

        /// <summary>Progress of the download, 0 to 1.</summary>
        public float DownloadProgress { get; private set; }

        /// <summary>A human-readable description of the current state.</summary>
        public string StatusMessage { get; private set; } = string.Empty;

        /// <summary>The manifest of the available update, when one was found.</summary>
        public EarthReleaseManifest AvailableUpdate { get; private set; }

        /// <summary>The failure reason, when the flow failed.</summary>
        public string ErrorMessage { get; private set; } = string.Empty;

        /// <summary>Raised whenever the state changes.</summary>
        public event Action<EarthUpdateState, string> StateChanged;

        /// <summary>True when an update is ready to be installed.</summary>
        public bool IsReadyToInstall => State == EarthUpdateState.ReadyToInstall;

        /// <summary>The installed version code.</summary>
        public int InstalledVersionCode => VersionCodeValue;

        /// <summary>The installed version name.</summary>
        public string InstalledVersionName => Application.version;

        /// <summary>
        /// The installed version code.  Unity exposes only the version name,
        /// so the Android package manager is queried through the Java bridge
        /// when it is available.
        /// </summary>
        public static int VersionCodeValue
        {
            get
            {
#if UNITY_ANDROID && !UNITY_EDITOR
                try
                {
                    using var unityPlayer = new AndroidJavaClass(
                        "com.unity3d.player.UnityPlayer");
                    using var activity = unityPlayer.GetStatic<AndroidJavaObject>(
                        "currentActivity");
                    using var packageManager = activity.Call<AndroidJavaObject>(
                        "getPackageManager");
                    using var packageInfo = packageManager.Call<AndroidJavaObject>(
                        "getPackageInfo", activity.Call<string>("getPackageName"), 0);
                    return packageInfo.Get<int>("versionCode");
                }
                catch (Exception)
                {
                    return 0;
                }
#else
                return 0;
#endif
            }
        }

        private void Start()
        {
            if (checkOnStart)
            {
                CheckForUpdates();
            }
        }

        private void OnApplicationPause(bool paused)
        {
            if (!paused && checkOnResume && State == EarthUpdateState.Idle)
            {
                CheckForUpdates();
            }
        }

        private void SetState(EarthUpdateState state, string message)
        {
            State = state;
            StatusMessage = message ?? string.Empty;
            StateChanged?.Invoke(state, StatusMessage);
        }

        /// <summary>Query the release feed for a newer build.</summary>
        public void CheckForUpdates()
        {
            if (State == EarthUpdateState.Checking || State == EarthUpdateState.Downloading)
            {
                return;
            }

            SetState(EarthUpdateState.Checking, "Checking for updates...");

            _request = UnityWebRequest.Get(manifestUrl);
            _request.timeout = 20;
            _request.SetRequestHeader("Accept", "application/json");

            _request.SendWebRequest().completed += _ =>
            {
                if (_request == null)
                {
                    return;
                }

                if (_request.result != UnityWebRequest.Result.Success)
                {
                    ErrorMessage = $"the release feed returned {_request.responseCode}";
                    SetState(EarthUpdateState.Failed,
                             "Could not reach the release feed. " + ErrorMessage);
                    _request.Dispose();
                    _request = null;
                    return;
                }

                string body = _request.downloadHandler.text;
                _request.Dispose();
                _request = null;

                EarthReleaseManifest manifest;
                try
                {
                    manifest = JsonUtility.FromJson<EarthReleaseManifest>(body);
                }
                catch (Exception exception)
                {
                    ErrorMessage = exception.Message;
                    SetState(EarthUpdateState.Failed, "The release manifest is malformed.");
                    return;
                }

                if (manifest == null)
                {
                    SetState(EarthUpdateState.Failed, "The release manifest is empty.");
                    return;
                }

                // A manifest that fails validation is rejected outright.  A
                // downgrade is not an update.
                if (!manifest.Validate(ApplicationId, InstalledVersionCode, allowedHosts))
                {
                    ErrorMessage = manifest.ValidationError;
                    SetState(EarthUpdateState.Failed,
                             "The release manifest was rejected: " + ErrorMessage);
                    return;
                }

                if (!manifest.IsNewerThan(InstalledVersionCode))
                {
                    SetState(EarthUpdateState.UpToDate,
                             $"EARTH {Application.version} is up to date.");
                    return;
                }

                AvailableUpdate = manifest;
                SetState(EarthUpdateState.UpdateAvailable,
                         $"Version {manifest.DisplayVersion} is available.");
            };
        }

        /// <summary>Download the available update and verify it.</summary>
        public void DownloadUpdate()
        {
            if (AvailableUpdate == null)
            {
                SetState(EarthUpdateState.Failed, "There is no update to download.");
                return;
            }

            DownloadProgress = 0f;
            SetState(EarthUpdateState.Downloading, "Downloading the update...");

#if UNITY_ANDROID && !UNITY_EDITOR
            try
            {
                using var unityPlayer = new AndroidJavaClass(
                    "com.unity3d.player.UnityPlayer");
                using var activity = unityPlayer.GetStatic<AndroidJavaObject>(
                    "currentActivity");

                using var uri = new AndroidJavaClass("android.net.Uri")
                    .CallStatic<AndroidJavaObject>("parse", AvailableUpdate.apk_url);

                // The request is constructed through the Java bridge so
                // that the instance methods can be called on it.
                using var request = new AndroidJavaObject(
                    "android.app.DownloadManager$Request", uri);

                request.Call<AndroidJavaObject>("setMimeType", ApkMimeType);
                request.Call<AndroidJavaObject>("setTitle",
                    "EARTH " + AvailableUpdate.version_name);
                request.Call<AndroidJavaObject>("setDescription",
                    "Downloading the EARTH update.");
                request.Call<AndroidJavaObject>("setNotificationVisibility", 1);
                request.Call<AndroidJavaObject>("setAllowedOverRoaming", true);

                using var manager = (AndroidJavaObject)activity.Call<AndroidJavaObject>(
                    "getSystemService", "download");
                _downloadId = manager.Call<long>("enqueue", request);

                if (_downloadId <= 0)
                {
                    SetState(EarthUpdateState.Failed,
                             "The download could not be started.");
                    return;
                }

                StartCoroutine(WatchDownload());
            }
            catch (Exception exception)
            {
                ErrorMessage = exception.Message;
                SetState(EarthUpdateState.Failed,
                         "The update could not be downloaded: " + ErrorMessage);
            }
#else
            SetState(EarthUpdateState.Failed,
                     "The updater is only available on an Android device.");
#endif
        }

#if UNITY_ANDROID && !UNITY_EDITOR
        private System.Collections.IEnumerator WatchDownload()
        {
            using var unityPlayer = new AndroidJavaClass(
                "com.unity3d.player.UnityPlayer");
            using var activity = unityPlayer.GetStatic<AndroidJavaObject>(
                "currentActivity");
            using var manager = (AndroidJavaObject)activity.Call<AndroidJavaObject>(
                "getSystemService", "download");

            var query = new AndroidJavaClass("android.app.DownloadManager$Query");

            while (true)
            {
                using var queryInstance = query.Call<AndroidJavaObject>("<init>");
                queryInstance.Call<AndroidJavaObject>("setFilterById",
                    new long[] { _downloadId });

                using var result = manager.Call<AndroidJavaObject>("query",
                    queryInstance);

                if (result != null && result.Call<bool>("moveToFirst"))
                {
                    // The download provider exposes its columns by name, but
                    // the cursor is read by index, so the name is resolved
                    // first.
                    int status = ReadIntColumn(result, "status");
                    int bytes = ReadIntColumn(result, "bytes_so_far");
                    int total = ReadIntColumn(result, "total_size");

                    if (total > 0)
                    {
                        DownloadProgress = Mathf.Clamp01((float)bytes / total);
                    }

                    if (status == 0)  // DownloadManager.STATUS_SUCCESSFUL
                    {
                        using var uri = manager.Call<AndroidJavaObject>(
                            "getUriForDownloadedFile", _downloadId);

                        if (uri == null)
                        {
                            SetState(EarthUpdateState.Failed,
                                     "The download could not be opened.");
                            yield break;
                        }

                        _downloadUri = uri.Call<string>("toString");
                        SetState(EarthUpdateState.Verifying, "Verifying the download...");
                        yield return VerifyDownload(activity, manager);
                        yield break;
                    }

                    if (status == 4)  // DownloadManager.STATUS_FAILED
                    {
                        SetState(EarthUpdateState.Failed,
                                 "The download failed.");
                        yield break;
                    }
                }

                yield return new WaitForSecondsRealtime(0.5f);
            }
        }

        /// <summary>Read an integer column of the download cursor by name.</summary>
        private static int ReadIntColumn(AndroidJavaObject cursor, string column)
        {
            int index = cursor.Call<int>("getColumnIndex", column);
            if (index < 0)
            {
                return -1;
            }

            return cursor.Call<int>("getColumnInt", index);
        }

        private System.Collections.IEnumerator VerifyDownload(
            AndroidJavaObject activity, AndroidJavaObject manager)
        {
            string expected = AvailableUpdate.sha256;
            string actual = string.Empty;
            long size = 0;

            using var contentResolver = activity.Call<AndroidJavaObject>(
                "getContentResolver");
            using var uri = new AndroidJavaClass("android.net.Uri")
                .CallStatic<AndroidJavaObject>("parse", _downloadUri);
            using var stream = (AndroidJavaObject)contentResolver.Call<AndroidJavaObject>(
                "openInputStream", uri);

            if (stream == null)
            {
                SetState(EarthUpdateState.Failed,
                         "The downloaded file could not be opened.");
                yield break;
            }

            using var sha = SHA256.Create();
            var buffer = new byte[1 << 16];
            long total = 0;

            // The stream is read on the main thread in small blocks so that
            // the hashing does not stall the frame; it is small enough that
            // this is acceptable, and the alternative would need a
            // background thread that Unity's WebRequest layer cannot
            // provide here.
            int read = stream.Call<int>("read", buffer, 0, buffer.Length);
            while (read > 0)
            {
                total += read;
                sha.TransformBlock(buffer, 0, read, buffer, 0);
                read = stream.Call<int>("read", buffer, 0, buffer.Length);
            }

            sha.TransformFinalBlock(Array.Empty<byte>(), 0, 0);
            size = total;

            byte[] digest = sha.Hash;
            var builder = new StringBuilder(64);
            foreach (byte value in digest)
            {
                builder.Append(value.ToString("x2"));
            }

            actual = builder.ToString();

            if (!string.Equals(actual, expected, StringComparison.Ordinal))
            {
                ErrorMessage = $"expected SHA-256 {expected} but the file hashes to {actual}";
                DiscardDownload(manager);
                SetState(EarthUpdateState.Failed,
                         "The downloaded file failed its checksum. It was discarded.");
                yield break;
            }

            if (AvailableUpdate.apk_size_bytes > 0 && size != AvailableUpdate.apk_size_bytes)
            {
                ErrorMessage =
                    $"expected {AvailableUpdate.apk_size_bytes} bytes but the file is {size}";
                DiscardDownload(manager);
                SetState(EarthUpdateState.Failed,
                         "The downloaded file has an unexpected size. It was discarded.");
                yield break;
            }

            DownloadProgress = 1f;
            SetState(EarthUpdateState.ReadyToInstall,
                     "The update is verified and ready to install.");
        }

        private void DiscardDownload(AndroidJavaObject manager)
        {
            try
            {
                manager.Call<int>("remove", new long[] { _downloadId });
            }
            catch (Exception)
            {
                // The download will be cleaned up by the system.
            }
        }
#endif

        /// <summary>
        /// Hand the verified APK to Android's package installer.
        ///
        /// Android shows its own confirmation dialog; the user must approve
        /// the install, and the "install unknown apps" permission for this
        /// source must be granted.  The app never bypasses either.
        /// </summary>
        public void InstallUpdate()
        {
            if (State != EarthUpdateState.ReadyToInstall || string.IsNullOrEmpty(_downloadUri))
            {
                SetState(EarthUpdateState.Failed, "There is no verified update to install.");
                return;
            }

#if UNITY_ANDROID && !UNITY_EDITOR
            try
            {
                using var unityPlayer = new AndroidJavaClass(
                    "com.unity3d.player.UnityPlayer");
                using var activity = unityPlayer.GetStatic<AndroidJavaObject>(
                    "currentActivity");

                using var apkUri = new AndroidJavaClass("android.net.Uri")
                    .CallStatic<AndroidJavaObject>("parse", _downloadUri);

                // The intent is constructed through the Java bridge so that
                // its instance methods can be called on it.
                using var intent = new AndroidJavaObject(
                    "android.content.Intent", "android.intent.action.VIEW");

                intent.Call<AndroidJavaObject>("setDataAndType", apkUri, ApkMimeType);

                // The package installer reads the file through the content
                // URI, so the read permission has to be granted explicitly.
                intent.Call<AndroidJavaObject>("addFlags", 1); // FLAG_GRANT_READ_URI_PERMISSION

                using var packageManager = activity.Call<AndroidJavaObject>(
                    "getPackageManager");
                using var resolved = packageManager.Call<AndroidJavaObject>(
                    "resolveActivity", intent, 0);

                if (resolved == null)
                {
                    SetState(EarthUpdateState.Failed,
                             "No application on this device can install the update.");
                    return;
                }

                activity.Call<AndroidJavaObject>("startActivity", intent);

                SetState(EarthUpdateState.Installing,
                         "Handing the update to Android's installer.");
            }
            catch (Exception exception)
            {
                ErrorMessage = exception.Message;
                SetState(EarthUpdateState.Failed,
                         "Android's installer could not be started: " + ErrorMessage);
            }
#else
            SetState(EarthUpdateState.Failed,
                     "Installation is only available on an Android device.");
#endif
        }

        /// <summary>Cancel any in-flight check or download.</summary>
        public void Cancel()
        {
            if (_request != null)
            {
                _request.Abort();
                _request.Dispose();
                _request = null;
            }

#if UNITY_ANDROID && !UNITY_EDITOR
            if (_downloadId > 0)
            {
                try
                {
                    using var unityPlayer = new AndroidJavaClass(
                        "com.unity3d.player.UnityPlayer");
                    using var activity = unityPlayer.GetStatic<AndroidJavaObject>(
                        "currentActivity");
                    using var manager = (AndroidJavaObject)activity.Call<AndroidJavaObject>(
                        "getSystemService", "download");
                    manager.Call<int>("remove", new long[] { _downloadId });
                }
                catch (Exception)
                {
                    // The system will clean the download up on its own.
                }

                _downloadId = -1;
                _downloadUri = string.Empty;
            }
#endif

            SetState(EarthUpdateState.Cancelled, "The update was cancelled.");
        }

        /// <summary>Defer the update; the installed version keeps working.</summary>
        public void Defer()
        {
            SetState(EarthUpdateState.Idle,
                     "The update was deferred. The current version keeps working.");
        }

        /// <summary>The URI of the verified download, when one exists.</summary>
        public string DownloadUri => _downloadUri;
    }
}
