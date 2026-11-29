/* Service Worker — Mapa GTA 6 - Leonida (PWA 100% Offline)
 *
 * Versão v4:
 * - Pré-cache dos arquivos essenciais (HTML, CSS, JS, JSON, atlas, vendor, ícones e tiles base).
 * - Network-First com fallback offline nos arquivos principais (HTML, JS, CSS, JSON).
 * - Cache sob demanda para tiles locais em tiles/ (TILES_CACHE).
 * - Cache sob demanda para fotos externas dos pontos em media.mapgenie.io (MEDIA_CACHE),
 *   incluindo respostas opacas (no-cors) para que fotos abertas funcionem offline em Modo Avião.
 */

const APP_CACHE = "gta6-leonida-app-v6";
const TILES_CACHE = "gta6-leonida-tiles-v6";
const MEDIA_CACHE = "gta6-leonida-media-v6";

const EXTERNAL_MEDIA_HOSTS = new Set(["media.mapgenie.io", "cdn.mapgenie.io"]);

const PRECACHE_ASSETS = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "./manifest.json",
  "./gta6_dados.json",
  "./assets/atlas.png",
  "./assets/icon-192.png",
  "./assets/icon-512.png",
  "./assets/icon-maskable-512.png",
  "./assets/apple-touch-icon.png",
  "./vendor/leaflet/leaflet.css",
  "./vendor/leaflet/leaflet.js",
  // Tiles base de visão geral
  "./tiles/day/0/0/0.jpg",
  "./tiles/day/1/0/0.jpg",
  "./tiles/day/1/0/1.jpg",
  "./tiles/day/1/1/0.jpg",
  "./tiles/day/1/1/1.jpg",
  "./tiles/night/0/0/0.jpg",
  "./tiles/night/1/0/0.jpg",
  "./tiles/night/1/0/1.jpg",
  "./tiles/night/1/1/0.jpg",
  "./tiles/night/1/1/1.jpg",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(APP_CACHE)
      .then((cache) =>
        Promise.all(
          PRECACHE_ASSETS.map((url) =>
            cache.add(new Request(url, { cache: "reload" })).catch(() => null)
          )
        )
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  const validCaches = new Set([APP_CACHE, TILES_CACHE, MEDIA_CACHE]);
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.map((key) => {
            if (!validCaches.has(key)) {
              return caches.delete(key);
            }
            return Promise.resolve();
          })
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);

  // 0. Fotos externas dos pontos (media.mapgenie.io): Cache-First sob demanda (suporta opaque/CORS)
  if (EXTERNAL_MEDIA_HOSTS.has(url.hostname)) {
    event.respondWith(
      caches.open(MEDIA_CACHE).then(async (mediaCache) => {
        const cached = await mediaCache.match(req);
        if (cached) return cached;

        try {
          const networkResp = await fetch(req);
          if (networkResp && (networkResp.ok || networkResp.type === "opaque")) {
            mediaCache.put(req, networkResp.clone());
          }
          return networkResp;
        } catch {
          return new Response("", { status: 404, statusText: "Offline media not cached" });
        }
      })
    );
    return;
  }

  if (url.origin !== self.location.origin) return;

  // Nunca intercepta rotas da API local de backup
  if (url.pathname.startsWith("/api/")) return;

  // 1. Tiles do mapa: Cache-First com gravação sob demanda em TILES_CACHE
  if (url.pathname.includes("/tiles/")) {
    event.respondWith(
      caches.open(TILES_CACHE).then(async (tileCache) => {
        const cached = (await tileCache.match(req)) || (await caches.match(req));
        if (cached) return cached;

        try {
          const networkResp = await fetch(req);
          if (networkResp && networkResp.ok) {
            tileCache.put(req, networkResp.clone());
          }
          return networkResp;
        } catch {
          return new Response("", { status: 404, statusText: "Offline tile not cached" });
        }
      })
    );
    return;
  }

  // 2. Arquivos principais (HTML, JS, CSS, JSON, manifest): Network-First com fallback para cache offline
  const isCoreFile =
    req.mode === "navigate" ||
    url.pathname.endsWith(".html") ||
    url.pathname.endsWith(".js") ||
    url.pathname.endsWith(".css") ||
    url.pathname.endsWith(".json");

  if (isCoreFile) {
    event.respondWith(
      fetch(req)
        .then((networkResp) => {
          if (networkResp && networkResp.ok) {
            const cloneReq = networkResp.clone();
            const cloneNav = req.mode === "navigate" ? networkResp.clone() : null;
            caches.open(APP_CACHE).then((cache) => {
              cache.put(req, cloneReq);
              if (cloneNav) {
                cache.put("./index.html", cloneNav);
              }
            });
          }
          return networkResp;
        })
        .catch(async () => {
          const cached =
            (await caches.match(req)) ||
            (req.mode === "navigate" ? await caches.match("./index.html") : null);
          return cached || new Response("Offline", { status: 503, statusText: "Offline" });
        })
    );
    return;
  }

  // 3. Demais ativos estáticos (atlas.png, ícones PNG, vendor): Cache-First
  event.respondWith(
    caches.match(req).then(async (cached) => {
      if (cached) return cached;
      try {
        const networkResp = await fetch(req);
        if (networkResp && networkResp.ok) {
          const cache = await caches.open(APP_CACHE);
          cache.put(req, networkResp.clone());
        }
        return networkResp;
      } catch {
        return new Response("", { status: 503, statusText: "Offline" });
      }
    })
  );
});
