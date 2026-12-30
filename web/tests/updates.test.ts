import { describe, expect, it } from "vitest";
import {
  fetchLatestUpdate,
  findLatestApkRelease,
  isUpdateAvailable,
} from "../src/updates";

const APK = "EARTH-web-37f624b-debug.apk";
const URL = `https://github.com/csrgogames/earth/releases/download/web-37f624b/${APK}`;

function release(tag: string, assets: Array<{ name: string; browser_download_url: string }>) {
  return {
    tag_name: tag,
    html_url: `https://github.com/csrgogames/earth/releases/tag/${tag}`,
    assets,
  };
}

describe("findLatestApkRelease", () => {
  it("finds the newest web-* release with an APK asset", () => {
    const found = findLatestApkRelease([
      release("web-37f624b", [{ name: APK, browser_download_url: URL }]),
      release("web-aaaaaaa", [{ name: "x.apk", browser_download_url: "u" }]),
    ]);
    expect(found?.tag).toBe("web-37f624b");
    expect(found?.sha).toBe("37f624b");
    expect(found?.apkUrl).toBe(URL);
  });

  it("skips tags without the web-<sha> shape and releases without APKs", () => {
    const found = findLatestApkRelease([
      release("v1.2.3", [{ name: APK, browser_download_url: URL }]),
      release("web-bbbbbbb", []),
      release("web-ccccccc", [{ name: APK, browser_download_url: URL }]),
    ]);
    expect(found?.sha).toBe("ccccccc");
  });

  it("returns null on garbage input", () => {
    expect(findLatestApkRelease(null)).toBeNull();
    expect(findLatestApkRelease({})).toBeNull();
    expect(findLatestApkRelease([])).toBeNull();
  });
});

describe("isUpdateAvailable", () => {
  const latest = { tag: "web-37f624b", sha: "37f624b", apkUrl: URL, htmlUrl: "" };

  it("same build (full sha starts with tag sha) is not an update", () => {
    expect(isUpdateAvailable("37f624b5d84847495a1ee85a6bfc4ace5a13a791", latest)).toBe(false);
    expect(isUpdateAvailable("37f624b", latest)).toBe(false);
  });

  it("different build is an update", () => {
    expect(isUpdateAvailable("b3f6418deadbeef", latest)).toBe(true);
  });

  it("dev builds and missing data never prompt", () => {
    expect(isUpdateAvailable("dev", latest)).toBe(false);
    expect(isUpdateAvailable("", latest)).toBe(false);
    expect(isUpdateAvailable("37f624b", null)).toBe(false);
  });
});

describe("fetchLatestUpdate", () => {
  it("returns the release only when newer than the running build", async () => {
    const fakeFetch = (async () =>
      ({
        ok: true,
        json: async () => [release("web-37f624b", [{ name: APK, browser_download_url: URL }])],
      }) as Response) as typeof fetch;
    expect((await fetchLatestUpdate("b3f6418x", fakeFetch))?.sha).toBe("37f624b");
    expect(await fetchLatestUpdate("37f624b5d8", fakeFetch)).toBeNull();
  });

  it("swallows network and HTTP failures", async () => {
    const boom = (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    expect(await fetchLatestUpdate("b3f6418", boom)).toBeNull();
    const notOk = (async () => ({ ok: false, json: async () => [] }) as Response) as typeof fetch;
    expect(await fetchLatestUpdate("b3f6418", notOk)).toBeNull();
  });
});
