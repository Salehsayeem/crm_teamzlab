/**
 * Bikri service worker (P3.16) — hand-rolled on the platform ServiceWorker +
 * Cache APIs (no Workbox: TRD §1 pins no SW library; TECH §8's parenthetical
 * is not a version-locked dependency).
 *
 * Strategies (brief):
 *   /_next/static/*        → cache-first (immutable hashed assets)
 *   navigations (GET)      → network-first → cache → precached /offline
 *   GET /api/v1/*          → network-first → cache fallback, EXCEPT /auth/*
 *                            and /billing/* (identity/money planes never
 *                            touch Cache Storage)
 *   non-GET / cross-origin → passthrough (the mutation queue is client-side)
 *
 * Tenant hygiene: the client purges `bikri-api-*` buckets on session clear /
 * workspace switch (lib/sw-register.ts purgeApiCache).
 */

const VERSION = "v1";
const SHELL_CACHE = `bikri-shell-${VERSION}`;
const STATIC_CACHE = `bikri-static-${VERSION}`;
const API_CACHE = `bikri-api-${VERSION}`;
const CACHES = [SHELL_CACHE, STATIC_CACHE, API_CACHE];

// One static bn+en-aware fallback route is the whole precached app shell;
// hashed chunks fill the runtime caches as visited.
const PRECACHE = ["/offline"];
const API_DENYLIST = ["/api/v1/auth/", "/api/v1/billing/"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      await cache.addAll(PRECACHE);
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (name.startsWith("bikri-") && !CACHES.includes(name)) await caches.delete(name);
      }
      await self.clients.claim();
    })(),
  );
});

/** Network-first with cache fallback; undefined = let the browser fail
 * through so the screen shows its honest offline/error state. */
async function networkFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  try {
    const response = await fetch(request);
    if (response.ok) cache.put(request, response.clone());
    return response;
  } catch {
    return (await cache.match(request)) || undefined;
  }
}

/** Cache-first for immutable hashed assets. */
async function cacheFirst(request, cacheName) {
  const cached = await caches.match(request);
  if (cached) return cached;
  const cache = await caches.open(cacheName);
  const response = await fetch(request);
  if (response.ok) cache.put(request, response.clone());
  return response;
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return; // passthrough — never cached, never queued here
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return; // passthrough

  // Identity/money planes: never wrapped, never cached.
  if (API_DENYLIST.some((prefix) => url.pathname.startsWith(prefix))) return;

  if (url.pathname.startsWith("/api/v1/")) {
    // Network-first → cache → fail through honestly (§4 error state).
    event.respondWith(networkFirst(request, API_CACHE).then((r) => r ?? fetch(request)));
    return;
  }
  if (url.pathname.startsWith("/_next/static/")) {
    event.respondWith(cacheFirst(request, STATIC_CACHE));
    return;
  }
  if (request.mode === "navigate") {
    event.respondWith(
      networkFirst(request, SHELL_CACHE).then(
        (r) => r ?? caches.match("/offline").then((offline) => offline ?? fetch(request)),
      ),
    );
  }
  // Everything else (manifest, icons, images): default browser handling.
});
