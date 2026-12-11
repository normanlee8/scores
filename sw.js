// Norman Scores Service Worker
// - App shell (HTML/CSS/JS, every module): cache-first from a versioned copy
//   made at install, so the app opens instantly, with no wait on the network.
//   Bump VERSION with every push: the new copy is fetched in the background,
//   then swapped in when the app is next put away (app.js, "updates").
// - Fonts & ESPN team logos: cache-first (logos capped to protect iOS quota)
// - Live score/summary APIs: never cached (always live network)
// - localhost: network-first, so edits show on reload

const VERSION = "v100";
const SHELL_CACHE = `ns-shell-${VERSION}`;
const LOGO_CACHE = "ns-logos-v2"; // (not versioned with app updates; v2 purges old opaque entries)
const MAX_LOGOS = 220;

const CORE_ASSETS = [
  "./",
  "./scoreboard.css",
  "./cards.js",
  "./app.js",
  "./search.js",
  "./game.css",
  "./game.js",
  "./team.css",
  "./team.js",
  "./teams.js?v=2",
  "./manifest.json",
  "./fonts/inter-latin.woff2",
  "./fonts/sunghyun-sans-400-latin.woff2",
  "./fonts/sunghyun-sans-500-latin.woff2",
  "./fonts/sunghyun-sans-600-latin.woff2",
  "./fonts/sunghyun-sans-700-latin.woff2",
  "./apple-touch-icon.png",
];

const IS_LOCAL = self.location.hostname === "localhost" || self.location.hostname === "127.0.0.1";

self.addEventListener("install", (e) => {
  e.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE);
    // (cache: "reload": past the browser's own cache, so the copy is this version's)
    await cache.addAll(CORE_ASSETS.map((u) => new Request(u, { cache: "reload" })));
    // The first install takes over at once; an update waits for the page to
    // say it's a good moment (so a page never mixes two versions' files)
    if (!self.registration.active) await self.skipWaiting();
  })());
});

self.addEventListener("message", (e) => {
  if (e.data === "activate") self.skipWaiting();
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

  // ESPN team / league logos: cache-first with bounded LRU/FIFO cap.
  // Always fetch with CORS (a.espncdn.com sends Access-Control-Allow-Origin: *)
  // so one cached response serves both CORS (<img crossorigin="anonymous"> on
  // college cards) and no-cors <img>s, and real HTTP errors (like a missing
  // /500-dark/ logo) are never cached as opaque responses.
  if (url.hostname === "a.espncdn.com" && (req.destination === "image" || /\.(png|svg|webp|jpg)$/i.test(url.pathname) || url.pathname.includes("/combiner/"))) {
    e.respondWith((async () => {
      const cache = await caches.open(LOGO_CACHE);
      const hit = await cache.match(req.url);
      if (hit && (hit.type !== "opaque" || req.mode !== "cors")) return hit;
      let res;
      try {
        res = await fetch(req.url, { mode: "cors", credentials: "omit" });
      } catch {
        res = await fetch(req);
      }
      if (res && res.ok) {
        cache.put(req.url, res.clone()).then(() => trimLogoCache(cache)).catch(() => {});
      }
      return res;
    })());
    return;
  }

  // Only handle same-origin app shell & fonts below
  if (url.origin !== self.location.origin) return;
  const isPage = req.mode === "navigate";

  e.respondWith((async () => {
    const cache = await caches.open(SHELL_CACHE);
    const hit = isPage
      ? await cache.match("./", { ignoreSearch: true }) || await cache.match(req, { ignoreSearch: true })
      : await cache.match(req);
    const net = () => fetch(IS_LOCAL ? new Request(req, { cache: "no-cache" }) : req).then((res) => {
      if (res && res.ok && !isPage) cache.put(req, res.clone()).catch(() => {});
      return res;
    });
    // localhost: the latest edit, the copy only when the server is down
    if (IS_LOCAL) return net().catch(() => hit || Response.error());
    if (hit) return hit;
    return net().catch(() => Response.error());
  })());
});
