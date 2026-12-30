// Tile client tests: base-path resolution (the GitHub Pages /earth/ bug
// class), LRU cache bounds, HTTP failure handling, abort behaviour.

import { afterEach, describe, expect, it, vi } from "vitest";
import { dataUrl, normalizeBaseUrl, TileClient, tileUrl } from "../src/data/tileClient";

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubFetchOk(payload: Uint8Array = new Uint8Array([9, 9, 9])): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async () => new Response(new Blob([payload as BlobPart]), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("base-path URL resolution", () => {
  it("normalises the base to a single trailing slash", () => {
    expect(normalizeBaseUrl("/earth/")).toBe("/earth/");
    expect(normalizeBaseUrl("/earth")).toBe("/earth/");
    expect(normalizeBaseUrl("/")).toBe("/");
    expect(normalizeBaseUrl("")).toBe("");
  });

  it("builds pack-relative tile URLs under the base", () => {
    expect(tileUrl("/earth/", "terrain", 2, 3, 1)).toBe("/earth/data/terrain/2/3/1.terrain");
    expect(tileUrl("/earth", "imagery", 0, 0, 0)).toBe("/earth/data/imagery/0/0/0.jpg");
    expect(tileUrl("/", "hydrology", 5, 9, 9)).toBe("/data/hydrology/5/9/9.hyd");
    expect(tileUrl("", "terrain", 4, 8, 6)).toBe("data/terrain/4/8/6.terrain");
    expect(dataUrl("/earth/", "landcover/landcover.png")).toBe("/earth/data/landcover/landcover.png");
  });
});

describe("TileClient cache", () => {
  it("serves repeat requests from cache without extra network fetches", async () => {
    const fetchMock = stubFetchOk();
    const client = new TileClient("/earth/");
    const a = await client.fetchBytes("terrain", 1, 0, 0);
    const b = await client.fetchBytes("terrain", 1, 0, 0);
    expect(a).toBe(b);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(client.stats.networkFetches).toBe(1);
    expect(client.stats.cacheHits).toBe(1);
    expect(client.stats.bytesDownloaded).toBeGreaterThan(0);
  });

  it("evicts least-recently-used entries beyond the bound", async () => {
    stubFetchOk();
    const client = new TileClient("/", 2);
    await client.fetchBytes("imagery", 1, 0, 0); // A
    await client.fetchBytes("imagery", 1, 1, 0); // B
    await client.fetchBytes("imagery", 1, 2, 0); // C -> evicts A
    expect(client.stats.cacheEvictions).toBe(1);
    expect(client.stats.cacheEntries).toBe(2);

    const before = client.stats.networkFetches;
    await client.fetchBytes("imagery", 1, 2, 0); // C still cached
    expect(client.stats.networkFetches).toBe(before);
    await client.fetchBytes("imagery", 1, 0, 0); // A was evicted -> network
    expect(client.stats.networkFetches).toBe(before + 1);
  });

  it("surfaces HTTP errors instead of returning empty bytes", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("nope", { status: 404, statusText: "Not Found" })),
    );
    const client = new TileClient("/earth/");
    await expect(client.fetchBytes("terrain", 4, 8, 6)).rejects.toThrow(/404/);
  });

  it("rejects promptly when the caller aborts mid-flight", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, 50));
        return new Response(new Uint8Array([1]), { status: 200 });
      }),
    );
    const client = new TileClient("/");
    const controller = new AbortController();
    const pending = client.fetchBytes("terrain", 0, 0, 0, controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });

  it("rejects immediately for an already-aborted signal without network use", async () => {
    const fetchMock = stubFetchOk();
    const client = new TileClient("/");
    const controller = new AbortController();
    controller.abort();
    await expect(client.fetchBytes("terrain", 0, 0, 0, controller.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
