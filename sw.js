// Norman Scores Service Worker
// - Fonts & ESPN team logos: cache-first (logos capped to protect iOS quota)
// - App shell (HTML/CSS/JS): stale-while-revalidate in production (instant repeat
//   opens, silent background update), network-first on localhost for clean dev
// - Live score/summary APIs: never cached (always live network)

const VERSION = "v1";
const SHELL_CACHE = `ns-shell-${VERSION}`;
const LOGO_CACHE = `ns-logos-${VERSION}`;
const MAX_LOGOS = 220;

const CORE_ASSETS = [
  "./",
  "./index.html",
  "./scoreboard.css",
  "./cards.js",
  "./app.js",
  "./manifest.json",
  "./fonts/inter-latin.woff2",
  "./fonts/nunito-latin.woff2",
];

const IS_LOCAL = self.location.hostname === "localhost" || self.location.hostname === "127.0.0.1";

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(SHELL_CACHE)
      .then((cache) => cache.addAll(CORE_ASSETS))
      .catch(() => {})
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k !== SHELL_CACHE && k !== LOGO_CACHE).map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

async function trimLogoCache(cache) {
  const keys = await cache.keys();
  if (keys.length <= MAX_LOGOS) return;
  const excess = keys.length - MAX_LOGOS;
  await Promise.all(keys.slice(0, excess).map((k) => cache.delete(k)));
}

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  // Never intercept live sports APIs
  if (
    url.hostname === "site.api.espn.com" ||
    url.hostname === "site.web.api.espn.com" ||
    url.hostname === "api.thescore.com"
  ) return;

  // ESPN team / league logos: cache-first with bounded LRU/FIFO cap
  if (url.hostname === "a.espncdn.com" && (req.destination === "image" || /\.(png|svg|webp|jpg)$/i.test(url.pathname) || url.pathname.includes("/combiner/"))) {
    e.respondWith((async () => {
      const cache = await caches.open(LOGO_CACHE);
      const hit = await cache.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res && (res.ok || res.type === "opaque")) {
        cache.put(req, res.clone()).then(() => trimLogoCache(cache)).catch(() => {});
      }
      return res;
    })());
    return;
  }

  // Only handle same-origin app shell & fonts below
  if (url.origin !== self.location.origin) return;

  // Fonts: cache-first (immutable)
  if (url.pathname.includes("/fonts/")) {
    e.respondWith((async () => {
      const cache = await caches.open(SHELL_CACHE);
      const hit = await cache.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res && res.ok) cache.put(req, res.clone()).catch(() => {});
      return res;
    })());
    return;
  }

  // Same-origin HTML/CSS/JS/icons:
  // network-first on localhost so local edits show immediately;
  // stale-while-revalidate in production for instant 0ms repeat launches.
  if (IS_LOCAL) {
    e.respondWith((async () => {
      const cache = await caches.open(SHELL_CACHE);
      try {
        const res = await fetch(req);
        if (res && res.ok) cache.put(req, res.clone()).catch(() => {});
        return res;
      } catch {
        const hit = await cache.match(req);
        return hit || (req.mode === "navigate" ? cache.match("./index.html") : Response.error());
      }
    })());
    return;
  }

  e.respondWith((async () => {
    const cache = await caches.open(SHELL_CACHE);
    const hit = await cache.match(req);
    const net = fetch(req).then((res) => {
      if (res && res.ok) cache.put(req, res.clone()).catch(() => {});
      return res;
    }).catch(() => null);
    if (hit) {
      e.waitUntil(net);
      return hit;
    }
    const fresh = await net;
    return fresh || (req.mode === "navigate" ? cache.match("./index.html") : Response.error());
  })());
});
