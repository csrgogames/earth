// EARTH - release manifest.
//
// The manifest is the trust root of the update flow.  It is published
// alongside the APK in the GitHub release and describes exactly one build.
//
// Validation rules (see the security section of the architecture document):
//   * the schema must be the one this build understands;
//   * the application id must match the installed app exactly;
//   * the version code must be strictly greater than the installed one;
//   * the download URL must be HTTPS and on the allowed host;
//   * the SHA-256 must be a 64 character lower-case hexadecimal string;
//   * the release tag must match the version name.

using System;
using System.Text.RegularExpressions;

namespace EARTH.Update
{
    /// <summary>The release manifest published with each GitHub release.</summary>
    [Serializable]
    public sealed class EarthReleaseManifest
    {
        /// <summary>Schema identifier of this manifest format.</summary>
        public const string ExpectedSchema = "earth-release/1";

        public string schema = ExpectedSchema;
        public string app_id = string.Empty;
        public string version_name = string.Empty;
        public int version_code;
        public int minimum_supported_version_code;
        public string release_tag = string.Empty;
        public string apk_url = string.Empty;
        public string sha256 = string.Empty;
        public long apk_size_bytes;
        public bool mandatory;
        public string release_notes = string.Empty;
        public string published_at_utc = string.Empty;
        public string commit_sha = string.Empty;

        /// <summary>The reason the manifest was rejected, when it was.</summary>
        public string ValidationError { get; private set; }

        private static readonly Regex Sha256Pattern =
            new Regex("^[0-9a-f]{64}$", RegexOptions.Compiled);

        /// <summary>
        /// Validate this manifest against the installed application.
        /// </summary>
        public bool Validate(string installedAppId, int installedVersionCode,
                             string[] allowedHosts)
        {
            ValidationError = null;

            if (string.IsNullOrEmpty(schema) || schema != ExpectedSchema)
            {
                return Fail($"unsupported manifest schema '{schema}'");
            }

            if (string.IsNullOrEmpty(app_id))
            {
                return Fail("the manifest has no application id");
            }

            if (!string.Equals(app_id, installedAppId, StringComparison.Ordinal))
            {
                return Fail(
                    $"the manifest is for '{app_id}' but this app is '{installedAppId}'");
            }

            if (version_code <= 0)
            {
                return Fail("the manifest has a non-positive version code");
            }

            if (version_code <= installedVersionCode)
            {
                return Fail(
                    $"the manifest version code {version_code} is not newer than " +
                    $"the installed {installedVersionCode}");
            }

            if (string.IsNullOrEmpty(version_name))
            {
                return Fail("the manifest has no version name");
            }

            if (!string.IsNullOrEmpty(release_tag) &&
                !release_tag.EndsWith(version_name, StringComparison.Ordinal))
            {
                return Fail(
                    $"the release tag '{release_tag}' does not match the version " +
                    $"name '{version_name}'");
            }

            if (string.IsNullOrEmpty(apk_url))
            {
                return Fail("the manifest has no APK url");
            }

            if (!Uri.TryCreate(apk_url, UriKind.Absolute, out Uri uri))
            {
                return Fail("the APK url is not a valid absolute url");
            }

            if (!string.Equals(uri.Scheme, "https", StringComparison.OrdinalIgnoreCase))
            {
                return Fail($"the APK url scheme '{uri.Scheme}' is not https");
            }

            if (allowedHosts != null && allowedHosts.Length > 0)
            {
                bool hostAllowed = false;
                foreach (string host in allowedHosts)
                {
                    if (string.Equals(uri.Host, host, StringComparison.OrdinalIgnoreCase))
                    {
                        hostAllowed = true;
                        break;
                    }
                }

                if (!hostAllowed)
                {
                    return Fail($"the APK host '{uri.Host}' is not in the allow list");
                }
            }

            if (string.IsNullOrEmpty(sha256))
            {
                return Fail("the manifest has no SHA-256 checksum");
            }

            if (!Sha256Pattern.IsMatch(sha256))
            {
                return Fail("the SHA-256 checksum is not 64 lower-case hex digits");
            }

            if (apk_size_bytes <= 0)
            {
                return Fail("the manifest has no APK size");
            }

            return true;
        }

        private bool Fail(string reason)
        {
            ValidationError = reason;
            return false;
        }

        /// <summary>True when the manifest describes a newer build.</summary>
        public bool IsNewerThan(int installedVersionCode) =>
            version_code > installedVersionCode;

        /// <summary>The human-readable version, for the UI.</summary>
        public string DisplayVersion =>
            string.IsNullOrEmpty(version_name) ? version_code.ToString() : version_name;
    }
}
