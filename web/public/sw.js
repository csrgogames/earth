/* EARTH service worker — versioned runtime cache with old-cache cleanup.
 *
 * Strategy (deliberately conservative about data):
 *  - Navigations: network-first, falling back to the cached app shell when
 *    offline (so a repeat visitor always gets the branded loading screen
 *    and then the app, never a browser error page).
 *  - Static assets (same-origin JS/CSS/PNG/manifest): stale-while-revalidate
 *    into the versioned cache.
 *  - Data tiles under data/: cache-first but BOUNDED (max ~400 entries,
 *    oldest evicted) and the multi-megabyte hydrology pack is not cached at
 *    all. The app streams tiles on demand; the SW only remembers what the
 *    user actually visited, per the migration spec.
 * Bump VERSION on release to invalidate cleanly.
 */
const VERSION = "earth-v1";
const STATIC_CACHE = VERSION + "-static";
const DATA_CACHE = VERSION + "-data";
const MAX_DATA_ENTRIES = 400;

self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names
          .filter((n) => n.startsWith("earth-") && n !== STATIC_CACHE && n !== DATA_CACHE)
          .map((n) => caches.delete(n)),
      );
      await self.clients.claim();
    })(),
  );
});

async function trimCache(cache, max) {
  const keys = await cache.keys();
  if (keys.length <= max) return;
  await Promise.all(keys.slice(0, keys.length - max).map((k) => cache.delete(k)));
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  const isNavigation = request.mode === "navigate";
  const isData = url.pathname.includes("/data/");
  const isHydrology = url.pathname.includes("/data/hydrology/");

  if (isNavigation) {
    event.respondWith(
      (async () => {
        try {
          const fresh = await fetch(request);
          if (fresh.ok) {
            const cache = await caches.open(STATIC_CACHE);
            await cache.put(request, fresh.clone());
          }
          return fresh;
        } catch {
          const cache = await caches.open(STATIC_CACHE);
          const cached =
            (await cache.match(request)) || (await cache.match(new URL("./index.html", self.location.href)));
          if (cached) return cached;
          throw new Error("offline and no cached shell");
        }
      })(),
    );
    return;
  }

  if (isHydrology) {
    return; // never cache the multi-megabyte hydrology pack
  }

  if (isData) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(DATA_CACHE);
        const hit = await cache.match(request);
        if (hit) return hit;
        const fresh = await fetch(request);
        if (fresh.ok) {
          await cache.put(request, fresh.clone());
          await trimCache(cache, MAX_DATA_ENTRIES);
        }
        return fresh;
      })(),
    );
    return;
  }

  // Static assets: stale-while-revalidate.
  event.respondWith(
    (async () => {
      const cache = await caches.open(STATIC_CACHE);
      const hit = await cache.match(request);
      const network = fetch(request)
        .then((fresh) => {
          if (fresh.ok) {
            cache.put(request, fresh.clone()).catch(() => undefined);
          }
          return fresh;
        })
        .catch(() => hit);
      return hit || network;
    })(),
  );
});
