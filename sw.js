/* Service Worker — Mapa GTA 6 - Leonida (PWA 100% Offline)
 *
 * Estratégias:
 * - Pré-cache no install: shell completo (HTML, CSS, JS, JSON, atlas, vendor Leaflet, ícones e tiles base).
 * - Cache sob demanda (Cache-First + salvar no cache) para todos os tiles visitados em tiles/.
 * - Funciona offline em Modo Avião no Android, iOS e Desktop.
 */

const APP_CACHE = "gta6-leonida-app-v1";
const TILES_CACHE = "gta6-leonida-tiles-v1";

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
  // Tiles base de visão geral (garante o mapa visível mesmo antes do primeiro zoom offline)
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
  const validCaches = new Set([APP_CACHE, TILES_CACHE]);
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
  if (url.origin !== self.location.origin) return;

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

  // 2. Navegação (HTML): tenta cache primeiro para abrir instantaneamente em Modo Avião
  if (req.mode === "navigate") {
    event.respondWith(
      caches.match("./index.html").then(async (cached) => {
        if (cached) {
          // Atualiza em segundo plano se houver rede
          fetch(req)
            .then((resp) => {
              if (resp && resp.ok) {
                caches.open(APP_CACHE).then((c) => c.put("./index.html", resp));
              }
            })
            .catch(() => {});
          return cached;
        }
        try {
          const networkResp = await fetch(req);
          if (networkResp && networkResp.ok) {
            const cache = await caches.open(APP_CACHE);
            cache.put("./index.html", networkResp.clone());
          }
          return networkResp;
        } catch {
          return new Response("Offline", { status: 503, statusText: "Offline" });
        }
      })
    );
    return;
  }

  // 3. Demais arquivos essenciais do app (JS, CSS, JSON, atlas, vendor, ícones): Cache-First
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
