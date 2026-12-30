// EARTH - tile fetching: base-aware URLs, bounded LRU cache, cancellation.
//
// All tile URLs are relative to the Vite base URL (import.meta.env.BASE_URL),
// so the same build works at "/" locally and at "/earth/" on GitHub Pages.
// No URL in this file (or anywhere in the app) hard-codes a leading "/".

export type TileKind = "terrain" | "imagery" | "hydrology";

const TILE_EXTENSION: Record<TileKind, string> = {
  terrain: "terrain",
  imagery: "jpg",
  hydrology: "hyd",
};

/** Normalise a base URL to exactly one trailing slash ("data/..." joins it). */
export function normalizeBaseUrl(baseUrl: string): string {
  if (baseUrl === "") {
    return "";
  }
  return baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
}

/** Pack-relative URL for one tile, e.g. "/earth/data/terrain/2/3/1.terrain". */
export function tileUrl(
  baseUrl: string,
  kind: TileKind,
  level: number,
  x: number,
  y: number,
): string {
  return `${normalizeBaseUrl(baseUrl)}data/${kind}/${level}/${x}/${y}.${TILE_EXTENSION[kind]}`;
}

/** URL for a non-tile file inside the staged data tree. */
export function dataUrl(baseUrl: string, relativePath: string): string {
  const clean = relativePath.replace(/^\/+/, "");
  return `${normalizeBaseUrl(baseUrl)}data/${clean}`;
}

export interface TileClientStats {
  requests: number;
  cacheHits: number;
  networkFetches: number;
  bytesDownloaded: number;
  cacheEntries: number;
  cacheEvictions: number;
}

export class TileClient {
  readonly baseUrl: string;
  private readonly maxCacheEntries: number;
  private readonly cache = new Map<string, Uint8Array>();
  private readonly inflight = new Map<string, Promise<Uint8Array>>();
  readonly stats: TileClientStats = {
    requests: 0,
    cacheHits: 0,
    networkFetches: 0,
    bytesDownloaded: 0,
    cacheEntries: 0,
    cacheEvictions: 0,
  };

  constructor(baseUrl: string, maxCacheEntries = 256) {
    this.baseUrl = normalizeBaseUrl(baseUrl);
    this.maxCacheEntries = maxCacheEntries;
  }

  urlFor(kind: TileKind, level: number, x: number, y: number): string {
    return tileUrl(this.baseUrl, kind, level, x, y);
  }

  /** Fetch raw tile bytes through the bounded cache. Honours AbortSignal. */
  async fetchBytes(
    kind: TileKind,
    level: number,
    x: number,
    y: number,
    signal?: AbortSignal,
  ): Promise<Uint8Array> {
    const url = this.urlFor(kind, level, x, y);
    this.stats.requests++;

    const cached = this.cache.get(url);
    if (cached !== undefined) {
      // Refresh LRU position.
      this.cache.delete(url);
      this.cache.set(url, cached);
      this.stats.cacheHits++;
      return cached;
    }

    if (signal?.aborted) {
      throw abortError();
    }

    let pending = this.inflight.get(url);
    if (pending === undefined) {
      pending = this.fetchAndCache(url);
      this.inflight.set(url, pending);
      const cleanup = (): void => {
        this.inflight.delete(url);
      };
      pending.then(cleanup, cleanup);
    }

    const bytes = await pending;
    if (signal?.aborted) {
      throw abortError();
    }
    return bytes;
  }

  private async fetchAndCache(url: string): Promise<Uint8Array> {
    this.stats.networkFetches++;
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`Tile request failed: ${response.status} ${response.statusText} for ${url}`);
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    this.stats.bytesDownloaded += bytes.byteLength;

    this.cache.set(url, bytes);
    while (this.cache.size > this.maxCacheEntries) {
      const oldest = this.cache.keys().next().value as string;
      this.cache.delete(oldest);
      this.stats.cacheEvictions++;
    }
    this.stats.cacheEntries = this.cache.size;
    return bytes;
  }

  clearCache(): void {
    this.cache.clear();
    this.stats.cacheEntries = 0;
  }
}

function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError());
      return;
    }
    const onAbort = (): void => reject(abortError());
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

function abortError(): Error {
  const error = new Error("Tile request aborted");
  error.name = "AbortError";
  return error;
}
