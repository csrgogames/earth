// EARTH (web) - self-update check against GitHub releases.
//
// On every native launch the app asks GitHub for the newest `web-*`
// prerelease (the Android APK builds published by CI) and compares its
// commit SHA with the SHA baked into this build (__BUILD_SHA__). If a
// newer build exists, the UI shows an Update button; tapping it hands
// the APK URL to the native ApkUpdater plugin (web/android), which
// downloads the file with progress events and fires the system
// installer intent — no manual browser download needed.
//
// The check is silent on any failure (offline app, rate limit, no
// release yet): the bundled data pack keeps the app fully usable
// offline, and updates are a convenience, never a blocker.

import { Capacitor, registerPlugin } from "@capacitor/core";
import type { PluginListenerHandle } from "@capacitor/core";

export interface UpdateInfo {
  /** Release tag, e.g. "web-37f624b". */
  tag: string;
  /** Short commit SHA from the tag, e.g. "37f624b". */
  sha: string;
  /** Direct APK download URL (release asset). */
  apkUrl: string;
  /** Human-readable release page URL. */
  htmlUrl: string;
}

interface GhAsset {
  name?: string;
  browser_download_url?: string;
}

interface GhRelease {
  tag_name?: string;
  html_url?: string;
  assets?: GhAsset[];
}

const RELEASES_URL =
  "https://api.github.com/repos/csrgogames/earth/releases?per_page=10";

/** Newest `web-<sha>` release carrying an APK asset, or null. */
export function findLatestApkRelease(releases: unknown): UpdateInfo | null {
  if (!Array.isArray(releases)) {
    return null;
  }
  for (const rel of releases as GhRelease[]) {
    const tag = rel?.tag_name ?? "";
    const m = /^web-([0-9a-f]{7,40})$/.exec(tag);
    if (!m) {
      continue;
    }
    const asset = (rel.assets ?? []).find(
      (a) => a?.name?.endsWith(".apk") && !!a.browser_download_url,
    );
    if (!asset) {
      continue;
    }
    return {
      tag,
      sha: m[1] as string,
      apkUrl: asset.browser_download_url as string,
      htmlUrl: rel.html_url ?? "",
    };
  }
  return null;
}

/**
 * True when `latest` is a different build than the running one.
 * The baked SHA is the full 40-char commit in CI builds; the tag
 * carries the short form — either being a prefix of the other means
 * "same build". Dev builds ("dev") never prompt.
 */
export function isUpdateAvailable(
  currentSha: string,
  latest: UpdateInfo | null,
): boolean {
  if (!latest || !currentSha || currentSha === "dev") {
    return false;
  }
  return !(currentSha.startsWith(latest.sha) || latest.sha.startsWith(currentSha));
}

/** Fetch the newest release and report it only if it is newer. */
export async function fetchLatestUpdate(
  currentSha: string,
  doFetch: typeof fetch = fetch,
): Promise<UpdateInfo | null> {
  try {
    const res = await doFetch(RELEASES_URL, {
      headers: { Accept: "application/vnd.github+json" },
    });
    if (!res.ok) {
      return null;
    }
    const latest = findLatestApkRelease(await res.json());
    return isUpdateAvailable(currentSha, latest) ? latest : null;
  } catch {
    return null;
  }
}

// -- native installer bridge -------------------------------------------------

interface ApkUpdaterPlugin {
  downloadAndInstall(options: {
    url: string;
    filename?: string;
  }): Promise<{ ok: boolean }>;
  addListener(
    eventName: "downloadProgress",
    listenerFunc: (event: { percent: number }) => void,
  ): Promise<PluginListenerHandle>;
}

const ApkUpdater = registerPlugin<ApkUpdaterPlugin>("ApkUpdater", {
  web: () => ({
    downloadAndInstall: async () => {
      throw new Error("ApkUpdater is only available in the native app");
    },
    addListener: async () => ({ remove: async () => undefined }),
  }),
});

/**
 * Download the APK and open the system installer. On web (no native
 * plugin) this falls back to opening the direct download URL, which
 * browsers/Android download managers handle natively.
 */
export async function downloadAndInstallApk(
  info: UpdateInfo,
  onProgress?: (percent: number) => void,
): Promise<void> {
  if (!Capacitor.isNativePlatform()) {
    window.open(info.apkUrl, "_blank", "noopener");
    return;
  }
  let handle: PluginListenerHandle | undefined;
  try {
    handle = await ApkUpdater.addListener("downloadProgress", (e) => {
      onProgress?.(e.percent);
    });
    await ApkUpdater.downloadAndInstall({ url: info.apkUrl });
  } finally {
    await handle?.remove().catch(() => undefined);
  }
}
