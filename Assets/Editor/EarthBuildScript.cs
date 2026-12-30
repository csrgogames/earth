// EARTH - Android build automation.
//
// Builds an ARM64 release APK from the committed Unity project, signs it
// with the persistent owner-controlled signing identity, verifies the
// result, computes the SHA-256 checksum and writes the release manifest
// that the in-app updater consumes.
//
// The script is run from the command line by the GitHub Actions workflow:
//
//   Unity -batchmode -quit -projectPath . -executeMethod \
//       EARTH.Editor.EarthBuildScript.BuildReleaseAndroid \
//       -buildOutput <path> -buildVersion 1.0.1 -buildVersionCode 12
//
// The signing material is read from the environment and is never written to
// the repository, the build log or the release assets.

using System;
using System.Collections.Generic;
using Process = System.Diagnostics.Process;
using ProcessStartInfo = System.Diagnostics.ProcessStartInfo;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;
using UnityEditor;
using UnityEditor.Build.Reporting;
using UnityEditor.Build;
using UnityEngine;

namespace EARTH.Editor
{
    /// <summary>Builds and signs the EARTH Android application.</summary>
    public static class EarthBuildScript
    {
        /// <summary>The permanent application id.  It must never change.</summary>
        public const string ApplicationId = "com.csrgo.earth";

        /// <summary>The product name shown on the launcher.</summary>
        public const string ProductName = "EARTH";

        /// <summary>The minimum Android SDK level the client supports.</summary>
        public const int MinimumAndroidSdk = 26;

        /// <summary>The target Android SDK level.</summary>
        public const int TargetAndroidSdk = 34;

        /// <summary>The scene that is included in the build.</summary>
        public const string MainScene = "Assets/Scenes/Main.unity";

        // One GUID-named temporary keystore for this editor process.  The
        // path is created once, so ConfigureSigning and the cleanup in the
        // finally block refer to the same file, and concurrent builds never
        // overwrite or delete each other's signing material.
        private static readonly string TemporaryKeystore = Path.Combine(
            Path.GetTempPath(),
            $"earth-release-{Guid.NewGuid():N}.keystore");

        /// <summary>Build a signed release APK.</summary>
        public static void BuildReleaseAndroid()
        {
            string output = ArgumentValue("-buildOutput");
            if (string.IsNullOrEmpty(output))
            {
                output = Path.Combine(Directory.GetCurrentDirectory(), "Builds", "Android");
            }

            string versionName = ArgumentValue("-buildVersion");
            string versionCodeText = ArgumentValue("-buildVersionCode");

            if (string.IsNullOrEmpty(versionName) || string.IsNullOrEmpty(versionCodeText))
            {
                throw new BuildFailedException(
                    "The build requires -buildVersion and -buildVersionCode.");
            }

            if (!int.TryParse(versionCodeText, out int versionCode))
            {
                throw new BuildFailedException($"-buildVersionCode '{versionCodeText}' " +
                                               "is not an integer.");
            }

            Directory.CreateDirectory(output);

            string apkName = $"{ProductName}-{versionName}-arm64.apk";
            string apkPath = Path.Combine(output, apkName);

            ConfigurePlayerSettings(versionName, versionCode);
            ConfigureSigning();

            // The playable scene is generated from code and is not
            // committed; make sure it exists before BuildPlayer looks
            // for it by path.
            EarthSceneBuilder.EnsureMainScene();

            try
            {
                var options = new BuildPlayerOptions
                {
                    scenes = new[] { MainScene },
                    locationPathName = apkPath,
                    target = BuildTarget.Android,
                    targetGroup = BuildTargetGroup.Android,
                    options = BuildOptions.None
                };

                BuildReport report = BuildPipeline.BuildPlayer(options);
                BuildSummary summary = report.summary;

                Debug.Log($"EARTH build: result={summary.result}, " +
                          $"size={summary.totalSize} bytes, " +
                          $"time={summary.totalTime}, " +
                          $"errors={summary.totalErrors}, warnings={summary.totalWarnings}");

                // Surface the failing step's own messages: the summary
                // counts alone never say what actually went wrong, and
                // in CI the step messages are the only copy of the
                // underlying editor/Gradle error.
                foreach (BuildStep step in report.steps)
                {
                    foreach (BuildStepMessage message in step.messages)
                    {
                        if (message.type == LogType.Error)
                        {
                            Debug.LogError(
                                $"EARTH build step '{step.name}': {message.content}");
                        }
                    }
                }

                if (summary.result != BuildResult.Succeeded)
                {
                    throw new BuildFailedException(
                        $"The Android build failed with {summary.totalErrors} errors.");
                }

                if (!File.Exists(apkPath))
                {
                    throw new BuildFailedException($"The build reported success but " +
                                                   $"{apkPath} does not exist.");
                }

                VerifyApk(apkPath);

                string sha256 = ComputeSha256(apkPath);
                long size = new FileInfo(apkPath).Length;

                File.WriteAllText(Path.Combine(output, "SHA256SUMS.txt"),
                    $"{sha256}  {apkName}\n", new UTF8Encoding(false));

                WriteReleaseManifest(output, apkPath, apkName, versionName, versionCode,
                                     sha256, size);

                Debug.Log($"EARTH build: APK written to {apkPath}");
                Debug.Log($"EARTH build: SHA-256 {sha256}");
            }
            finally
            {
                // The temporary keystore must not survive the build, whatever
                // the outcome, because it holds the release signing secret.
                CleanUpSigningMaterial();
            }
        }

        /// <summary>Apply the player settings used by every Android build.</summary>
        public static void ConfigurePlayerSettings(string versionName, int versionCode)
        {
            PlayerSettings.companyName = "CSRGO";
            PlayerSettings.productName = ProductName;
            PlayerSettings.applicationIdentifier = ApplicationId;
            PlayerSettings.bundleVersion = versionName;
            PlayerSettings.Android.bundleVersionCode = versionCode;

            ConfigureIcons();
            Configure16KbPageSize();
            ConfigureSplashScreen();

            PlayerSettings.SetScriptingBackend(
                UnityEditor.Build.NamedBuildTarget.Android, ScriptingImplementation.IL2CPP);
            PlayerSettings.SetIl2CppCompilerConfiguration(
                UnityEditor.Build.NamedBuildTarget.Android, Il2CppCompilerConfiguration.Release);
            PlayerSettings.Android.targetArchitectures = AndroidArchitecture.ARM64;
            PlayerSettings.Android.minSdkVersion = AndroidSdkVersions.AndroidApiLevel26;
            PlayerSettings.Android.targetSdkVersion = (AndroidSdkVersions)TargetAndroidSdk;

            PlayerSettings.defaultInterfaceOrientation = UIOrientation.LandscapeLeft;
            PlayerSettings.allowedAutorotateToPortrait = false;
            PlayerSettings.allowedAutorotateToPortraitUpsideDown = false;
            PlayerSettings.allowedAutorotateToLandscapeRight = true;
            PlayerSettings.allowedAutorotateToLandscapeLeft = true;

            PlayerSettings.Android.forceSDCardPermission = false;
            PlayerSettings.Android.startInFullscreen = true;
            PlayerSettings.Android.renderOutsideSafeArea = false;
            PlayerSettings.Android.blitType = AndroidBlitType.Never;
            // graphicsJobs and virtualRealitySupported were removed from
            // PlayerSettings.Android in Unity 6; the project defaults
            // (graphics jobs on for Android, no VR) are what we want.

            PlayerSettings.colorSpace = ColorSpace.Linear;
            // OpenGL ES 3 only while the launch crash is isolated.
            // Vulkan-first and ES3-first builds both closed instantly
            // after rotating to landscape on the realme GT 6T, so
            // Vulkan is removed from the list entirely: if the app
            // still dies, graphics-API selection is eliminated as the
            // cause in the same step.  Vulkan can be re-added once the
            // app demonstrably launches.
            PlayerSettings.SetUseDefaultGraphicsAPIs(BuildTarget.Android, false);
            PlayerSettings.SetGraphicsAPIs(BuildTarget.Android, new[]
            {
                UnityEngine.Rendering.GraphicsDeviceType.OpenGLES3
            });

            // The updater downloads an APK into app-private storage and hands
            // it to the installer, which needs the package-archive intent.
            PlayerSettings.Android.androidTVCompatibility = false;
        }

        /// <summary>
        /// Disable the Unity splash screen.  Unity 6's generated
        /// launcher activity ships with android:enabled="false" and
        /// relies on an activity-alias for the splash hand-off; with
        /// small template differences that machinery can leave no
        /// enabled entry at all - the merged-manifest evidence showed
        /// exactly a disabled activity with a MAIN/LAUNCHER filter.
        /// Turning the splash off removes that whole pattern from the
        /// generated manifest.  Set by reflection and logged, like the
        /// page-size setting, so an API difference degrades to a
        /// warning instead of a compile error.
        /// </summary>
        private static void ConfigureSplashScreen()
        {
            try
            {
                Type splashScreen =
                    typeof(PlayerSettings).GetNestedType("SplashScreen");
                System.Reflection.PropertyInfo show =
                    splashScreen?.GetProperty("show");
                if (show == null)
                {
                    Debug.LogWarning(
                        "EARTH splash: SplashScreen.show not found; " +
                        "splash settings unchanged.");
                    return;
                }

                show.SetValue(null, false);
                Debug.Log("EARTH splash: SplashScreen.show=false requested.");
            }
            catch (Exception exception)
            {
                Debug.LogWarning(
                    $"EARTH splash: could not disable the splash screen: " +
                    $"{exception.Message}");
            }
        }

        /// <summary>
        /// Request 16 KB page-size alignment for the native libraries.
        /// Android 15+ devices may run with 16 KB pages, on which
        /// misaligned libraries fail to load and the app closes
        /// immediately on launch - the symptom of the first device
        /// installs.  The setting's exact name and host type vary
        /// between Unity versions, so every nested PlayerSettings type
        /// is searched for a writable boolean whose name mentions a
        /// page size; candidates and the outcome are logged with the
        /// "EARTH page16:".  Finding nothing is a warning, never a
        /// build failure; VerifyApk separately logs the actual ELF
        /// LOAD alignment of the shipped libraries.
        /// </summary>
        private static void Configure16KbPageSize()
        {
            try
            {
                const System.Reflection.BindingFlags flags =
                    System.Reflection.BindingFlags.Public |
                    System.Reflection.BindingFlags.NonPublic |
                    System.Reflection.BindingFlags.Instance |
                    System.Reflection.BindingFlags.Static;
                bool applied = false;

                var searched = new List<Type> { typeof(PlayerSettings) };
                searched.AddRange(typeof(PlayerSettings).GetNestedTypes(flags));

                foreach (Type type in searched)
                {
                    foreach (System.Reflection.PropertyInfo property in type.GetProperties(flags))
                    {
                        string name = property.Name;
                        if (name.IndexOf("16", StringComparison.OrdinalIgnoreCase) < 0 ||
                            name.IndexOf("page", StringComparison.OrdinalIgnoreCase) < 0)
                        {
                            continue;
                        }

                        bool isStatic =
                            property.GetMethod != null && property.GetMethod.IsStatic;
                        Debug.Log(
                            $"EARTH page16: candidate {type.FullName}.{name} " +
                            $"type={property.PropertyType.Name} " +
                            $"canWrite={property.CanWrite} static={isStatic}");
                        if (!property.CanWrite ||
                            property.PropertyType != typeof(bool))
                        {
                            continue;
                        }

                        object target = null;
                        try
                        {
                            if (!isStatic)
                            {
                                target = typeof(PlayerSettings)
                                    .GetProperty("Android", flags)?.GetValue(null);
                            }
                        }
                        catch (Exception)
                        {
                            target = null;
                        }

                        try
                        {
                            property.SetValue(target, true);
                            applied = true;
                            Debug.Log(
                                $"EARTH page16: applied {type.FullName}.{name}=true");
                        }
                        catch (Exception exception)
                        {
                            Debug.LogWarning(
                                $"EARTH page16: could not set " +
                                $"{type.FullName}.{name}: {exception.Message}");
                        }
                    }
                }

                if (!applied)
                {
                    Debug.LogWarning(
                        "EARTH page16: no writable 16KB page-size setting " +
                        "found in this Unity version.");
                }
            }
            catch (Exception exception)
            {
                Debug.LogWarning(
                    $"EARTH page16: settings search failed: {exception.Message}");
            }
        }

        /// <summary>
        /// Apply the committed app icon so the installed application shows
        /// EARTH's globe on the launcher instead of the editor's default
        /// icon.  The number of icon slots differs between Unity versions,
        /// so it is read back and filled with the same texture rather than
        /// hard-coded.  A failure here is not fatal: the build continues
        /// with the default icon and the problem is logged.
        /// </summary>
        private static void ConfigureIcons()
        {
            Texture2D icon = AssetDatabase.LoadAssetAtPath<Texture2D>(
                "Assets/Icons/EARTH-AppIcon.png");
            if (icon == null)
            {
                Debug.LogWarning(
                    "EARTH: Assets/Icons/EARTH-AppIcon.png was not found; " +
                    "the APK will use the default editor icon.");
                return;
            }

            try
            {
                Texture2D[] current =
                    PlayerSettings.GetIconsForTargetGroup(BuildTargetGroup.Android);
                int count = current != null && current.Length > 0 ? current.Length : 1;
                Texture2D[] icons = new Texture2D[count];
                for (int i = 0; i < icons.Length; i++)
                {
                    icons[i] = icon;
                }

                PlayerSettings.SetIconsForTargetGroup(BuildTargetGroup.Android, icons);
            }
            catch (Exception exception)
            {
                Debug.LogWarning(
                    $"EARTH: could not apply the application icon: {exception.Message}");
            }
        }

        /// <summary>
        /// Configure the Android signing identity from the environment.
        /// The keystore is decoded into a temporary file and removed again.
        /// </summary>
        public static void ConfigureSigning()
        {
            // The GameCI CLI forwards the signing credentials into the
            // build container as ANDROID_KEYSTORE_PASS,
            // ANDROID_KEYALIAS_NAME and ANDROID_KEYALIAS_PASS; accept
            // both spellings so local and CI builds behave the same.
            string keystoreBase64 = FirstEnvironmentVariable("ANDROID_KEYSTORE_BASE64");
            string keystorePassword = FirstEnvironmentVariable(
                "ANDROID_KEYSTORE_PASSWORD", "ANDROID_KEYSTORE_PASS");
            string keyAlias = FirstEnvironmentVariable(
                "ANDROID_KEY_ALIAS", "ANDROID_KEYALIAS_NAME");
            string keyPassword = FirstEnvironmentVariable(
                "ANDROID_KEY_PASSWORD", "ANDROID_KEYALIAS_PASS");

            // The environment variable is the documented switch, but in
            // CI the value passed through the CLI's --dockerEnv did not
            // reach the editor process, while custom editor parameters
            // demonstrably do (the version arguments arrive through the
            // same channel).  Accept the -earthAllowDebugSigning editor
            // argument as an equivalent, explicit opt-in.
            bool allowDebugSigning =
                string.Equals(
                    Environment.GetEnvironmentVariable("EARTH_ALLOW_DEBUG_SIGNING"),
                    "1", StringComparison.Ordinal) ||
                string.Equals(
                    ArgumentValue("-earthAllowDebugSigning"),
                    "1", StringComparison.Ordinal);

            if (string.IsNullOrEmpty(keystoreBase64) || string.IsNullOrEmpty(keystorePassword) ||
                string.IsNullOrEmpty(keyAlias) || string.IsNullOrEmpty(keyPassword))
            {
                if (!allowDebugSigning)
                {
                    // A release build that falls back to the debug keystore
                    // cannot upgrade an installed release build, and shipping
                    // it would misrepresent the release.  The build fails
                    // instead, unless the operator asks for a debug build
                    // explicitly.
                    throw new BuildFailedException(
                        "EARTH: the release signing material is missing.  Set " +
                        "ANDROID_KEYSTORE_BASE64, ANDROID_KEYSTORE_PASSWORD, " +
                        "ANDROID_KEY_ALIAS and ANDROID_KEY_PASSWORD, or set " +
                        "EARTH_ALLOW_DEBUG_SIGNING=1 to produce a debug-signed " +
                        "build that cannot be published.");
                }

                Debug.LogWarning(
                    "EARTH: EARTH_ALLOW_DEBUG_SIGNING is set; the APK will be " +
                    "built with the debug keystore.  A debug-signed APK cannot " +
                    "upgrade an installed release build.");
                PlayerSettings.Android.useCustomKeystore = false;
                return;
            }

            string temporaryKeystore = TemporaryKeystorePath();

            try
            {
                File.WriteAllBytes(temporaryKeystore, Convert.FromBase64String(keystoreBase64));

                PlayerSettings.Android.useCustomKeystore = true;
                PlayerSettings.Android.keystoreName = temporaryKeystore;
                PlayerSettings.Android.keystorePass = keystorePassword;
                PlayerSettings.Android.keyaliasName = keyAlias;
                PlayerSettings.Android.keyaliasPass = keyPassword;

                // The keystore has to survive the build; it is removed by
                // CleanUpSigningMaterial once the build has finished.
            }
            catch
            {
                CleanUpSigningMaterial();
                throw;
            }
        }

        /// <summary>The path of the temporary keystore used by the build.</summary>
        public static string TemporaryKeystorePath() => TemporaryKeystore;

        /// <summary>Delete only the temporary keystore owned by this process.</summary>
        public static void CleanUpSigningMaterial()
        {
            try
            {
                if (File.Exists(TemporaryKeystore))
                {
                    File.Delete(TemporaryKeystore);
                }
            }
            catch (Exception exception)
            {
                Debug.LogWarning($"EARTH: could not remove the temporary keystore: " +
                                 $"{exception.Message}");
            }
        }

        /// <summary>
        /// Verify the APK with the Android SDK tools.  The signature is
        /// checked with apksigner; badging and the merged manifest are
        /// checked with aapt.  The manifest check is not decoration: an
        /// APK whose launcher activity is missing or disabled installs
        /// perfectly, shows in Settings > Apps, and never appears in
        /// the launcher/app drawer - which is what the first device
        /// installs did.  The relevant manifest windows and badging
        /// lines are logged with an "EARTH manifest:" / "EARTH badging:"
        /// prefix so CI can surface them as annotations.
        /// </summary>
        private static void VerifyApk(string apkPath)
        {
            string toolDirectory = FindBuildToolsDirectory();
            if (toolDirectory == null)
            {
                throw new BuildFailedException(
                    "EARTH: Android SDK build-tools were not found, so the " +
                    "APK launcher entry could not be verified.  See the " +
                    "EARTH manifest log lines for the searched paths.");
            }

            string apksigner = Path.Combine(toolDirectory, "apksigner");
            if (File.Exists(apksigner))
            {
                RunTool(apksigner, $"verify --print-certs \"{apkPath}\"");
            }
            else
            {
                Debug.LogWarning(
                    "EARTH: apksigner was not found; skipping the signature " +
                    "verification step.");
            }

            LogNativeLibraries(apkPath);

            string aapt = Path.Combine(toolDirectory, "aapt");
            if (!File.Exists(aapt))
            {
                throw new BuildFailedException(
                    $"EARTH: aapt was not found in {toolDirectory}; the APK " +
                    "launcher entry could not be verified.");
            }

            string badging =
                RunToolCapturingOutput(aapt, $"dump badging \"{apkPath}\"");
            foreach (string rawLine in badging.Split('\n'))
            {
                string line = rawLine.Trim();
                if (line.StartsWith("package:") ||
                    line.StartsWith("application:") ||
                    line.StartsWith("launchable-activity:") ||
                    line.StartsWith("sdkVersion:") ||
                    line.StartsWith("targetSdkVersion:") ||
                    line.StartsWith("native-code:"))
                {
                    Debug.Log("EARTH badging: " + line);
                }
            }

            if (!badging.Contains("launchable-activity:"))
            {
                // aapt badging only reports launchable *activities*, not
                // activity-alias entries, so its absence is not fatal by
                // itself; the merged-manifest component check below is
                // authoritative.  Logged here so the badging shape is
                // visible in CI either way.
                Debug.Log(
                    "EARTH badging: no launchable-activity line " +
                    "(activity-alias entries are not reported by aapt).");
            }
            else
            {
                Debug.Log("EARTH: aapt confirmed a launchable activity.");
            }

            string xmltree = RunToolCapturingOutput(
                aapt, $"dump xmltree \"{apkPath}\" AndroidManifest.xml");
            List<List<string>> windows = LogManifestWindows(xmltree);
            LogComponentSummaries(windows);
            foreach (List<string> window in windows)
            {
                foreach (string line in window)
                {
                    Debug.Log("EARTH manifest: " + line);
                }
            }

            // A launcher entry only counts if its own component is
            // enabled: Unity's generated player activity ships with
            // android:enabled="false" in the merged manifest, so the
            // entry the drawer can use is the enabled activity-alias
            // declared in the plugin manifest.  The application window
            // contains the activity's lines (including its disabled
            // flag), so it correctly does not count either.
            bool hasEnabledLauncher = false;
            foreach (List<string> window in windows)
            {
                bool disabled = false;
                foreach (string line in window)
                {
                    if (line.Contains("android:enabled") &&
                        line.Trim().EndsWith("0x0"))
                    {
                        disabled = true;
                    }
                }

                string text = string.Join("\n", window);
                if (text.Contains("android.intent.category.LAUNCHER") &&
                    !disabled)
                {
                    hasEnabledLauncher = true;
                }
            }

            if (!hasEnabledLauncher)
            {
                throw new BuildFailedException(
                    "EARTH: no enabled MAIN/LAUNCHER component in the " +
                    "merged manifest; the app would install but not " +
                    "appear in the launcher.  See the EARTH manifest " +
                    "log lines.");
            }

            Debug.Log(
                "EARTH: merged manifest launcher entry verified " +
                "(MAIN/LAUNCHER present, application/activity enabled).");
        }

        /// <summary>
        /// Locate the newest Android SDK build-tools directory, from the
        /// environment first and then from the SDK bundled with the
        /// editor.  Every candidate is logged.
        /// </summary>
        private static string FindBuildToolsDirectory()
        {
            var candidates = new List<string>();

            string envRoot =
                Environment.GetEnvironmentVariable("ANDROID_SDK_ROOT");
            if (string.IsNullOrEmpty(envRoot))
            {
                envRoot = Environment.GetEnvironmentVariable("ANDROID_HOME");
            }

            if (!string.IsNullOrEmpty(envRoot))
            {
                candidates.Add(envRoot);
            }

            try
            {
                string editorDirectory =
                    Path.GetDirectoryName(EditorApplication.applicationPath);
                if (!string.IsNullOrEmpty(editorDirectory))
                {
                    candidates.Add(Path.Combine(
                        editorDirectory, "Data", "PlaybackEngines",
                        "AndroidPlayer", "SDK"));
                    candidates.Add(Path.GetFullPath(Path.Combine(
                        editorDirectory, "..", "Data", "PlaybackEngines",
                        "AndroidPlayer", "SDK")));
                }
            }
            catch (Exception exception)
            {
                Debug.LogWarning(
                    $"EARTH manifest: editor SDK lookup failed: {exception.Message}");
            }

            foreach (string sdkRoot in candidates)
            {
                string buildTools = Path.Combine(sdkRoot, "build-tools");
                Debug.Log(
                    $"EARTH manifest: sdk candidate {sdkRoot} " +
                    $"buildToolsExists={Directory.Exists(buildTools)}");
                if (!Directory.Exists(buildTools))
                {
                    continue;
                }

                string[] dirs = Directory.GetDirectories(buildTools);
                Array.Sort(dirs, (a, b) => string.CompareOrdinal(b, a));
                if (dirs.Length > 0)
                {
                    Debug.Log($"EARTH manifest: build-tools {dirs[0]}");
                    return dirs[0];
                }
            }

            return null;
        }

        /// <summary>
        /// Log the application and activity/activity-alias windows of
        /// the merged manifest and return their lines.  Indentation in
        /// aapt's xmltree dump marks nesting, so a window runs until
        /// the next element at the same or a lower indent.
        /// </summary>
        private static List<List<string>> LogManifestWindows(string xmltree)
        {
            var windows = new List<List<string>>();
            string[] lines = xmltree.Split('\n');
            for (int i = 0; i < lines.Length; i++)
            {
                string start = lines[i].TrimStart();
                if (!start.StartsWith("E: application") &&
                    !start.StartsWith("E: activity"))
                {
                    continue;
                }

                int indent = lines[i].Length - start.Length;
                var window = new List<string>();
                for (int j = i; j < lines.Length; j++)
                {
                    string trimmed = lines[j].TrimStart();
                    if (j > i && trimmed.StartsWith("E:") &&
                        lines[j].Length - trimmed.Length <= indent)
                    {
                        break;
                    }

                    string entry = lines[j].Trim();
                    window.Add(entry);
                }

                windows.Add(window);
            }

            return windows;
        }

        /// <summary>
        /// Log one compact line per manifest window: element, name,
        /// enabled, exported, alias target and whether the window
        /// contains a LAUNCHER category.  These lines are short enough
        /// to survive CI annotation truncation, unlike the full
        /// windows, and they state the merged result unambiguously.
        /// </summary>
        private static void LogComponentSummaries(List<List<string>> windows)
        {
            foreach (List<string> window in windows)
            {
                if (window.Count == 0)
                {
                    continue;
                }

                string text = string.Join("\n", window);
                Debug.Log(
                    $"EARTH component: {window[0]} " +
                    $"name={ManifestAttributeValue(window, "android:name")} " +
                    $"enabled={ManifestBoolValue(window, "android:enabled")} " +
                    $"exported={ManifestBoolValue(window, "android:exported")} " +
                    $"target={ManifestAttributeValue(window, "android:targetActivity")} " +
                    $"launcher={text.Contains("android.intent.category.LAUNCHER")}");
            }
        }

        /// <summary>The first quoted attribute value in a window, or "-".</summary>
        private static string ManifestAttributeValue(
            List<string> window, string attribute)
        {
            foreach (string line in window)
            {
                if (!line.Contains(attribute))
                {
                    continue;
                }

                int equals = line.IndexOf('=');
                if (equals < 0)
                {
                    continue;
                }

                string rest = line.Substring(equals + 1);
                int firstQuote = rest.IndexOf('"');
                if (firstQuote < 0)
                {
                    continue;
                }

                int secondQuote = rest.IndexOf('"', firstQuote + 1);
                if (secondQuote < 0)
                {
                    continue;
                }

                return rest.Substring(
                    firstQuote + 1, secondQuote - firstQuote - 1);
            }

            return "-";
        }

        /// <summary>The boolean attribute value in a window: true/false/-.</summary>
        private static string ManifestBoolValue(
            List<string> window, string attribute)
        {
            foreach (string line in window)
            {
                if (!line.Contains(attribute))
                {
                    continue;
                }

                string trimmed = line.Trim();
                if (trimmed.EndsWith("0xffffffff"))
                {
                    return "true";
                }

                if (trimmed.EndsWith("0x0"))
                {
                    return "false";
                }

                return "?";
            }

            return "-";
        }

        /// <summary>
        /// Log every native library in the APK and the ELF LOAD segment
        /// alignment of the Unity engine libraries.  On a 16 KB-page
        /// Android 15+ device, libraries whose LOAD segments are only
        /// 4 KB aligned fail to load and the app closes immediately on
        /// launch, before any managed code runs - which matches the
        /// observed symptom (window rotates to landscape, then the
        /// process is gone) exactly.
        /// </summary>
        private static void LogNativeLibraries(string apkPath)
        {
            try
            {
                using var fileStream = File.OpenRead(apkPath);
                using var archive =
                    new ZipArchive(fileStream, ZipArchiveMode.Read);
                foreach (ZipArchiveEntry entry in archive.Entries)
                {
                    if (!entry.FullName.StartsWith("lib/") ||
                        !entry.FullName.EndsWith(".so"))
                    {
                        continue;
                    }

                    Debug.Log(
                        $"EARTH apk: {entry.FullName} ({entry.Length} bytes)");
                    if (entry.FullName.Contains("libunity") ||
                        entry.FullName.Contains("libil2cpp") ||
                        entry.FullName.Contains("libmain"))
                    {
                        LogElfAlignments(entry);
                    }
                }
            }
            catch (Exception exception)
            {
                Debug.LogWarning(
                    $"EARTH elf: could not inspect the APK libraries: " +
                    $"{exception.Message}");
            }
        }

        /// <summary>Log the PT_LOAD segment alignments of one ELF library.</summary>
        private static void LogElfAlignments(ZipArchiveEntry entry)
        {
            byte[] buffer = new byte[65536];
            int read = 0;
            using (Stream stream = entry.Open())
            {
                int chunk;
                while (read < buffer.Length &&
                       (chunk = stream.Read(
                           buffer, read, buffer.Length - read)) > 0)
                {
                    read += chunk;
                }
            }

            if (read < 64 || buffer[0] != 0x7f || buffer[1] != (byte)'E' ||
                buffer[2] != (byte)'L' || buffer[3] != (byte)'F')
            {
                Debug.Log(
                    $"EARTH elf: {entry.FullName} is not an ELF file " +
                    $"(bytes read: {read}).");
                return;
            }

            // 64-bit little-endian ELF header: e_phoff at 32,
            // e_phentsize at 54, e_phnum at 56.  Elf64_Phdr: p_type at
            // +0 (PT_LOAD is 1), p_align at +48.
            uint phOff = BitConverter.ToUInt32(buffer, 32);
            ushort phEntSize = BitConverter.ToUInt16(buffer, 54);
            ushort phNum = BitConverter.ToUInt16(buffer, 56);
            var aligns = new List<string>();
            ulong maxAlign = 0;
            for (int i = 0; i < phNum; i++)
            {
                int at = (int)phOff + i * phEntSize;
                if (at + 56 > read)
                {
                    break;
                }

                if (BitConverter.ToUInt32(buffer, at) != 1)
                {
                    continue;
                }

                ulong align = BitConverter.ToUInt64(buffer, at + 48);
                aligns.Add(align.ToString());
                if (align > maxAlign)
                {
                    maxAlign = align;
                }
            }

            Debug.Log(
                $"EARTH elf: {entry.FullName} " +
                $"LOADaligns=[{string.Join(",", aligns)}] " +
                $"maxAlign={maxAlign} aligned16kb={maxAlign >= 16384}");
        }

        /// <summary>Run a tool and return its output; failures are fatal.</summary>
        private static string RunToolCapturingOutput(string tool, string arguments)
        {
            var info = new ProcessStartInfo(tool, arguments)
            {
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                UseShellExecute = false
            };

            using Process process = Process.Start(info);
            if (process == null)
            {
                throw new BuildFailedException($"EARTH: could not run {tool}.");
            }

            string output = process.StandardOutput.ReadToEnd();
            string error = process.StandardError.ReadToEnd();
            process.WaitForExit();

            Debug.Log($"EARTH: {Path.GetFileName(tool)} exit={process.ExitCode}");
            if (process.ExitCode != 0)
            {
                throw new BuildFailedException(
                    $"EARTH: {Path.GetFileName(tool)} failed with exit code " +
                    $"{process.ExitCode}: {error}".Trim());
            }

            return output + error;
        }

        private static void RunTool(string tool, string arguments)
        {
            try
            {
                var info = new ProcessStartInfo(tool, arguments)
                {
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                    UseShellExecute = false
                };

                using Process process = Process.Start(info);
                if (process == null)
                {
                    return;
                }

                string output = process.StandardOutput.ReadToEnd();
                string error = process.StandardError.ReadToEnd();
                process.WaitForExit();

                Debug.Log($"EARTH: {Path.GetFileName(tool)} exit={process.ExitCode}");
                if (!string.IsNullOrEmpty(output))
                {
                    Debug.Log(output);
                }

                if (!string.IsNullOrEmpty(error))
                {
                    Debug.LogWarning(error);
                }

                if (process.ExitCode != 0)
                {
                    throw new BuildFailedException(
                        $"{Path.GetFileName(tool)} failed with exit code {process.ExitCode}.");
                }
            }
            catch (BuildFailedException)
            {
                throw;
            }
            catch (Exception exception)
            {
                Debug.LogWarning($"EARTH: could not run {tool}: {exception.Message}");
            }
        }

        /// <summary>Compute the SHA-256 of a file as lower-case hex.</summary>
        public static string ComputeSha256(string path)
        {
            using var sha = SHA256.Create();
            using FileStream stream = File.OpenRead(path);
            byte[] digest = sha.ComputeHash(stream);

            var builder = new StringBuilder(64);
            foreach (byte value in digest)
            {
                builder.Append(value.ToString("x2", CultureInfo.InvariantCulture));
            }

            return builder.ToString();
        }

        /// <summary>The release manifest consumed by the in-app updater.</summary>
        [Serializable]
        private sealed class ReleaseManifestData
        {
            public string schema;
            public string app_id;
            public string version_name;
            public int version_code;
            public int minimum_supported_version_code;
            public string release_tag;
            public string apk_url;
            public string sha256;
            public long apk_size_bytes;
            public bool mandatory;
            public string release_notes;
            public string published_at_utc;
            public string commit_sha;
        }

        /// <summary>Write the release manifest consumed by the in-app updater.</summary>
        private static void WriteReleaseManifest(string output, string apkPath, string apkName,
                                                 string versionName, int versionCode,
                                                 string sha256, long size)
        {
            string tag = $"v{versionName}";
            string repository = Environment.GetEnvironmentVariable("EARTH_REPOSITORY");
            if (string.IsNullOrEmpty(repository))
            {
                repository = "csrgogames/earth";
            }

            string url = $"https://github.com/{repository}/releases/download/{tag}/{apkName}";

            // JsonUtility only serialises [Serializable] types, so this
            // must be a declared class: an anonymous type produces "{}".
            var manifest = new ReleaseManifestData
            {
                schema = "earth-release/1",
                app_id = ApplicationId,
                version_name = versionName,
                version_code = versionCode,
                minimum_supported_version_code = 1,
                release_tag = tag,
                apk_url = url,
                sha256 = sha256,
                apk_size_bytes = size,
                mandatory = false,
                release_notes = ReadReleaseNotes(),
                published_at_utc = DateTime.UtcNow.ToString("o"),
                commit_sha = ReadCommitSha()
            };

            string json = UnityEngine.JsonUtility.ToJson(manifest, true);
            File.WriteAllText(Path.Combine(output, "release-manifest.json"), json,
                              new UTF8Encoding(false));
        }

        private static string ReadReleaseNotes()
        {
            string path = Path.Combine(Directory.GetCurrentDirectory(), "CHANGELOG.md");
            if (!File.Exists(path))
            {
                return string.Empty;
            }

            try
            {
                string[] lines = File.ReadAllLines(path);
                var builder = new StringBuilder();
                foreach (string line in lines)
                {
                    if (line.StartsWith("## ", StringComparison.Ordinal))
                    {
                        break;
                    }

                    builder.AppendLine(line);
                }

                return builder.ToString().Trim();
            }
            catch (Exception)
            {
                return string.Empty;
            }
        }

        private static string ReadCommitSha()
        {
            string path = Path.Combine(Directory.GetCurrentDirectory(), ".git", "HEAD");
            if (!File.Exists(path))
            {
                return string.Empty;
            }

            try
            {
                string head = File.ReadAllText(path).Trim();
                if (!head.StartsWith("ref:", StringComparison.Ordinal))
                {
                    return head;
                }

                string reference = Path.Combine(Directory.GetCurrentDirectory(), ".git",
                                               head.Substring(4).Trim());
                return File.Exists(reference) ? File.ReadAllText(reference).Trim() : string.Empty;
            }
            catch (Exception)
            {
                return string.Empty;
            }
        }

        private static string ArgumentValue(string name)
        {
            // Last non-empty match wins: the GameCI CLI puts its own
            // arguments (for example -buildVersion, which may even be
            // empty) before the workflow's custom parameters, and the
            // workflow's values are the authoritative ones.
            string[] args = Environment.GetCommandLineArgs();
            for (int i = args.Length - 2; i >= 0; i--)
            {
                if (string.Equals(args[i], name, StringComparison.Ordinal) &&
                    !string.IsNullOrEmpty(args[i + 1]))
                {
                    return args[i + 1];
                }
            }

            return null;
        }

        private static string FirstEnvironmentVariable(params string[] names)
        {
            foreach (string name in names)
            {
                string value = Environment.GetEnvironmentVariable(name);
                if (!string.IsNullOrEmpty(value))
                {
                    return value;
                }
            }

            return null;
        }
    }
}
