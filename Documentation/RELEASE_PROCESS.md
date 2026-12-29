# The release process

This document describes how a signed EARTH release is produced, how the
in-app updater finds it, and what the owner has to configure.

---

## 1. The one-time setup

### 1.1 The signing identity

The Android signing key is the most important secret in the project.  **If
it is lost, no future build can update the installed application in place**,
and every user has to uninstall and reinstall, losing their save data.

Generate it once, under the owner's control:

```bash
keytool -genkeypair -v \
    -keystore earth-release.keystore \
    -alias earth \
    -keyalg RSA -keysize 4096 -validity 10000
```

Then:

1. **Back it up in at least two owner-controlled locations** — an
   encrypted offline copy and a second one somewhere else.  Test the
   restoration before you need it.
2. Encode it for the GitHub secret:

   ```bash
   base64 -w0 earth-release.keystore > earth-release.keystore.b64
   ```

3. Add the secrets to the repository:

   | Secret | Value |
   |---|---|
   | `ANDROID_KEYSTORE_BASE64` | The base64 of the keystore file |
   | `ANDROID_KEYSTORE_PASSWORD` | The keystore password |
   | `ANDROID_KEY_ALIAS` | The key alias, for example `earth` |
   | `ANDROID_KEY_PASSWORD` | The key password |

4. **Never** commit the keystore, its passwords, a decoded copy, or the
   base64.  `Tools/validate_repository.py` fails the build if a keystore
   appears in the repository, and `.gitignore` excludes the common
   patterns.

The workflow decodes the keystore into a temporary file inside the runner,
uses it for the build and deletes it afterwards.  It never reaches the
workflow log, the release assets or the Drive backup.

### 1.2 The Unity licence

| Strategy | Secrets |
|---|---|
| Personal (free) licence — recommended for Unity 6 | `UNITY_EMAIL`, `UNITY_PASSWORD` |
| Professional serial licence | `UNITY_SERIAL`, `UNITY_EMAIL`, `UNITY_PASSWORD` |
| Enterprise/Industry licence file | `UNITY_LICENSE` set to the contents of a valid `.ulf` file |

Unity no longer offers manual offline activation for Personal seats, and a
`.ulf` created on one machine is bound to that machine, so a personal
licence file copied into a CI secret does not activate an ephemeral runner.
The workflows pass all four values to GameCI, which picks serial, then
licence file, then a Personal account activation.

The editor version is pinned to `6000.0.40f1` in
`ProjectSettings/ProjectVersion.txt` and in every workflow.

### 1.3 The Google Drive backup

The Drive connector is used as a **secondary archive**, never as the source
of truth and never as the distribution channel.  The target structure is:

```text
EARTH/
  Source-Snapshots/
  Android-Releases/
  Build-Reports/
  Data-Manifests/
  Documentation/
```

Each uploaded file carries the version, the commit SHA and the date in its
name, for example:

```text
EARTH/Android-Releases/EARTH-1.0.1-arm64.apk
EARTH/Android-Releases/EARTH-1.0.1-arm64.apk.sha256
EARTH/Android-Releases/EARTH-1.0.1-release-manifest.json
EARTH/Build-Reports/EARTH-1.0.1-QA_REPORT.md
```

Never upload the keystore, the credentials or a token.

## 2. Producing a test build

Push a branch.  The `android-build` workflow runs and uploads the APK as a
workflow artefact.  Nothing is published.

The workflow can also be triggered manually:

```bash
gh workflow run android-build.yml -f version=0.1.0-test1
```

To install it on a connected device:

```bash
gh run download --name EARTH-0.1.0-test1
adb install -r EARTH-0.1.0-test1.apk
```

## 3. Producing a release

### 3.1 The version

The version name lives in the `VERSION` file.  The `versionCode` is the
number of commits on the branch, which increases monotonically and is never
reused.  Both are checked by `Tools/validate_repository.py`.

```bash
echo "1.0.1" > VERSION
```

### 3.2 The changelog

The release notes come from the top section of `CHANGELOG.md`.  Update it
before tagging.

### 3.3 The tag

```bash
git add VERSION CHANGELOG.md
git commit -m "release: 1.0.1"
git tag -a v1.0.1 -m "EARTH 1.0.1"
git push origin HEAD --tags
```

The tag triggers the `release` workflow, which:

1. runs the geospatial test suite,
2. stages the data packs,
3. builds and signs the APK,
4. writes `release-manifest.json` and `SHA256SUMS.txt`,
5. publishes a GitHub Release with the APK, the checksum and the manifest,
6. verifies that the published assets exist and that the manifest is
   complete.

### 3.4 The release manifest

The manifest is generated from the actual build output.  The download URL is
derived from the repository and the release tag, never hard-coded:

```json
{
  "schema": "earth-release/1",
  "app_id": "com.csrgo.earth",
  "version_name": "1.0.1",
  "version_code": 412,
  "minimum_supported_version_code": 1,
  "release_tag": "v1.0.1",
  "apk_url": "https://github.com/csrgogames/earth/releases/download/v1.0.1/EARTH-1.0.1-arm64.apk",
  "sha256": "…",
  "apk_size_bytes": 41234567,
  "mandatory": false,
  "release_notes": "…",
  "published_at_utc": "2026-12-29T10:00:00.0000000Z",
  "commit_sha": "…"
}
```

The client validates the manifest before it trusts it: the schema, the
package identity, the version, the HTTPS host, the release tag, the size and
the checksum must all be correct, and a downgrade is refused.

## 4. The in-app update

The client checks
`https://github.com/csrgogames/earth/releases/latest/download/release-manifest.json`.

The flow is:

1. **Check** — the manifest is fetched and validated.
2. **Download** — the APK is downloaded into the app's private storage.
3. **Verify** — the SHA-256 and the size are checked against the manifest.
   A file that fails is deleted.
4. **Install** — the verified APK is handed to Android's package
   installer with an `ACTION_VIEW` intent.

**Android shows its own confirmation and the user approves it.**  The
"install unknown apps" permission for the source has to be granted by the
user.  The app never bypasses either and never claims a silent install.

## 5. The Drive backup

After a successful release, copy the release assets to the Drive archive:

| File | Destination |
|---|---|
| The APK | `EARTH/Android-Releases/` |
| `SHA256SUMS.txt` | `EARTH/Android-Releases/` |
| `release-manifest.json` | `EARTH/Android-Releases/` |
| `QA_REPORT.md` | `EARTH/Build-Reports/` |
| `data/manifest.json` | `EARTH/Data-Manifests/` |
| A source snapshot | `EARTH/Source-Snapshots/` |

Verify that each uploaded file exists and has the expected size and
checksum.  Retry a transient failure safely and do not create a duplicate
with a conflicting name.  A backup failure is reported, but it does not
invalidate a successfully published GitHub release.

## 6. Rotating the credentials

| Secret | How to rotate it |
|---|---|
| The Unity licence | Update the account or serial secrets for the strategy in use.  The editor version can be changed in `ProjectSettings/ProjectVersion.txt` and in the workflows at the same time. |
| The Android keystore | **Do not rotate it.**  A new key means a new application.  The same key must sign every release. |
| The Drive connector | Reconnect it in Arena.  It only affects the backup. |

## 7. The troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| The workflow fails at the licence step | No licence strategy is configured, or the configured licence file is bound to another machine | Set `UNITY_EMAIL`/`UNITY_PASSWORD` (Personal), add `UNITY_SERIAL` (Professional), or use a valid Enterprise/Industry `.ulf` in `UNITY_LICENSE` |
| The release build stops before compiling | The signing secrets are missing | Check that all four `ANDROID_*` secrets are set.  A release build fails closed instead of silently using the debug key; `EARTH_ALLOW_DEBUG_SIGNING=1` is an explicit local opt-in only. |
| The updater does not find the release | The release is not published, or the manifest is missing | Check that the tag exists and that `release-manifest.json` is among the assets |
| The checksum does not match | The APK was modified after the build | Never re-sign a published APK; rebuild and re-release with a new version code |
| The install is refused | "Install unknown apps" is not granted for the source | The user grants it in the Android settings |
