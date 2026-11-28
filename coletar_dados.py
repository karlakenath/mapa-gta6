"""
Coletor de dados e ativos offline do MapGenie para o mapa interativo de GTA 6 (Leonida).

Uso:
  python coletar_dados.py                 # Coleta completa via Playwright + download de tiles/ícones/Leaflet
  python coletar_dados.py --from-existing # Reprocessa o gta6_dados.json existente e baixa tiles/ativos faltantes
"""

from __future__ import annotations

import argparse
import concurrent.futures
import json
import re
import struct
import sys
from pathlib import Path
from typing import Any
from urllib.parse import urljoin

import requests
from playwright.sync_api import sync_playwright

TARGET_URL = "https://mapgenie.io/grand-theft-auto-6/maps/leonida"
TILES_CDN_BASE = "https://tiles.mapgenie.io/games/"
BASE_DIR = Path(__file__).resolve().parent
OUTPUT_JSON = BASE_DIR / "gta6_dados.json"
TILES_DIR = BASE_DIR / "tiles"
ASSETS_DIR = BASE_DIR / "assets"
VENDOR_DIR = BASE_DIR / "vendor" / "leaflet"

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/131.0.0.0 Safari/537.36"
)

# Níveis de zoom originais (Mapbox z) baixados localmente:
# orig_z=8  -> local_z=0 (1x1     = 256px)
# orig_z=12 -> local_z=4 (16x16   = 4096px)
# orig_z=13 -> local_z=5 (32x32   = 8192px)
# orig_z=14 -> local_z=6 (64x64   = 16384px)
# orig_z=15 -> local_z=7 (128x128 = 32768px)
TILESET_MAX_LOCAL_ZOOM = {
    "Day": 7,    # 32768x32768 px (máscara real da ilha no z=7)
    "Night": 7,  # 32768x32768 px (máscara real da ilha no z=7)
}

# Bounding box exata da ilha de Leonida (+ margem de oceano) em zooms altos
ISLAND_LOCAL_BOUNDS = {
    5: {"x_min": 8, "x_max": 25, "y_min": 6, "y_max": 26},
    6: {"x_min": 17, "x_max": 49, "y_min": 12, "y_max": 52},
}


def compute_z7_island_row_ranges() -> dict[str, list[int]]:
    """
    Calcula por linha y (0..127) o intervalo [x_min, x_max] de tiles no zoom 7 (32768px)
    que cobrem toda a ilha de Leonida + águas rasas + 1 tile de margem de oceano,
    evitando baixar milhares de tiles de mar aberto vazio.
    """
    overview = TILES_DIR / "day" / "0" / "0" / "0.jpg"
    if not overview.exists():
        # Fallback retangular seguro caso o tile 0/0/0 ainda não exista
        return {str(y): [34, 98] for y in range(24, 105)}

    from PIL import Image

    img = Image.open(overview).convert("RGB")
    bg = img.getpixel((0, 0))
    rows: dict[int, list[int]] = {}
    for py in range(256):
        for px in range(256):
            pix = img.getpixel((px, py))
            if abs(pix[0] - bg[0]) + abs(pix[1] - bg[1]) + abs(pix[2] - bg[2]) > 12:
                base_x = px // 2
                base_y = py // 2
                for dy in (-1, 0, 1):
                    ny = base_y + dy
                    if 0 <= ny < 128:
                        for dx in (-1, 0, 1):
                            nx = base_x + dx
                            if 0 <= nx < 128:
                                if ny not in rows:
                                    rows[ny] = [nx, nx]
                                else:
                                    if nx < rows[ny][0]:
                                        rows[ny][0] = nx
                                    if nx > rows[ny][1]:
                                        rows[ny][1] = nx
    return {str(y): rows[y] for y in sorted(rows)}

LEAFLET_ASSETS = {
    "leaflet.css": "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css",
    "leaflet.js": "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js",
}


def is_bot_challenge(title: str, html_snippet: str) -> bool:
    lower_title = (title or "").lower()
    lower_html = (html_snippet or "").lower()
    markers = [
        "just a moment",
        "attention required",
        "cf-turnstile",
        "challenges.cloudflare.com",
        "verify you are human",
        "g-recaptcha",
        "hcaptcha",
    ]
    return any(m in lower_title or m in lower_html for m in markers)


def read_image_dimensions(path: Path) -> tuple[int, int]:
    """Lê dimensões (largura, altura) de PNG ou WebP sem dependências externas."""
    data = path.read_bytes()
    # PNG
    if data[:8] == b"\x89PNG\r\n\x1a\n" and len(data) >= 24:
        w, h = struct.unpack(">II", data[16:24])
        return int(w), int(h)
    # WebP (VP8X / VP8 / VP8L)
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        chunk = data[12:16]
        if chunk == b"VP8X" and len(data) >= 30:
            w = 1 + int.from_bytes(data[24:27], "little")
            h = 1 + int.from_bytes(data[27:30], "little")
            return w, h
        if chunk == b"VP8L" and len(data) >= 25:
            bits = int.from_bytes(data[21:25], "little")
            w = (bits & 0x3FFF) + 1
            h = ((bits >> 14) & 0x3FFF) + 1
            return w, h
        if chunk == b"VP8 " and len(data) >= 30:
            w = struct.unpack("<H", data[26:28])[0] & 0x3FFF
            h = struct.unpack("<H", data[28:30])[0] & 0x3FFF
            return w, h
    return 0, 0


def collect_via_playwright() -> dict[str, Any]:
    intercepted_json: dict[str, Any] = {}
    tile_requests: list[str] = []

    with sync_playwright() as p:
        browser = None
        for launch_kwargs in (
            {"channel": "chrome", "headless": True},
            {"channel": "msedge", "headless": True},
            {"headless": True},
        ):
            try:
                browser = p.chromium.launch(**launch_kwargs)
                break
            except Exception:
                continue
        if browser is None:
            raise RuntimeError("Nenhum navegador Chromium/Chrome/Edge disponível para o Playwright.")

        context = browser.new_context(
            user_agent=USER_AGENT,
            viewport={"width": 1440, "height": 900},
            locale="pt-BR",
        )
        page = context.new_page()

        def handle_response(response):
            url = response.url
            ctype = response.headers.get("content-type", "").lower()
            if "application/json" in ctype or url.endswith(".json"):
                if "mapgenie" in url or "atlas" in url or "locations" in url:
                    try:
                        intercepted_json[url] = response.json()
                    except Exception:
                        pass
            if any(ext in url.lower() for ext in (".jpg", ".jpeg", ".png", ".webp")):
                if "tiles.mapgenie.io" in url.lower():
                    tile_requests.append(url)

        page.on("response", handle_response)

        print(f"[INFO] Acessando {TARGET_URL} ...")
        response = page.goto(TARGET_URL, wait_until="networkidle", timeout=60000)
        status = response.status if response else None
        title = page.title()
        html_preview = page.content()[:15000]
        print(f"[INFO] HTTP status: {status} | Título: {title}")

        if is_bot_challenge(title, html_preview):
            browser.close()
            raise RuntimeError(
                f"BLOCKED_BY_CHALLENGE: Desafio anti-bot/CAPTCHA detectado (status={status}, título='{title}')."
            )

        page.wait_for_function("() => Boolean(window.mapData)", timeout=20000)

        map_data = page.evaluate("() => JSON.parse(JSON.stringify(window.mapData))")
        tiles_cdn_url = page.evaluate("() => window.tilesCdnUrl || null")
        cookies = context.cookies()
        browser.close()

    return {
        "source_url": TARGET_URL,
        "tiles_cdn_url": tiles_cdn_url,
        "mapData": map_data,
        "intercepted_json_urls": list(intercepted_json.keys()),
        "intercepted_json": intercepted_json,
        "observed_tile_urls_sample": sorted(set(tile_requests))[:10],
        "cookies": cookies,
    }


def download_file(session: requests.Session, url: str, dest: Path) -> bool:
    if dest.exists() and dest.stat().st_size > 0:
        return True
    try:
        resp = session.get(url, timeout=25)
        if resp.status_code == 200 and resp.content:
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(resp.content)
            return True
    except Exception:
        pass
    return False


def compute_region_center(region: dict[str, Any]) -> tuple[float | None, float | None]:
    """Calcula um ponto central (lat, lng) a partir das geometrias GeoJSON da região."""
    lats: list[float] = []
    lngs: list[float] = []

    def walk_coords(coords: Any):
        if isinstance(coords, list) and len(coords) >= 2 and all(isinstance(v, (int, float)) for v in coords[:2]):
            lngs.append(float(coords[0]))
            lats.append(float(coords[1]))
        elif isinstance(coords, list):
            for item in coords:
                walk_coords(item)

    for feat in region.get("features") or []:
        geom = feat.get("geometry") or {}
        if geom.get("type") == "Point" and isinstance(geom.get("coordinates"), list):
            c = geom["coordinates"]
            if len(c) >= 2:
                return float(c[1]), float(c[0])
        walk_coords(geom.get("coordinates"))

    if lats and lngs:
        return (min(lats) + max(lats)) / 2.0, (min(lngs) + max(lngs)) / 2.0
    return None, None


def download_tiles_for_sets(
    session: requests.Session,
    tile_sets: list[dict[str, Any]],
    tiles_cdn_base: str,
) -> list[dict[str, Any]]:
    local_tile_sets: list[dict[str, Any]] = []
    all_jobs: list[tuple[str, Path, str]] = []

    for ts in tile_sets:
        name = ts.get("name") or "Mapa"
        slug = re.sub(r"[^a-z0-9_-]", "", name.lower()) or f"set_{ts.get('id', 0)}"
        pattern = ts.get("pattern") or ""
        ext = ts.get("extension") or "jpg"
        orig_min_zoom = int(ts.get("min_zoom", 8))
        orig_tiles_max = int(ts.get("tiles_max_zoom", ts.get("max_zoom", 13)))
        max_local_z = min(
            TILESET_MAX_LOCAL_ZOOM.get(name, 4),
            orig_tiles_max - orig_min_zoom,
        )
        bounds = ts.get("bounds") or {}
        bg_color = ts.get("background_color") or "#1c2838"

        remote_pattern = (
            pattern
            if pattern.startswith("http")
            else urljoin(tiles_cdn_base.rstrip("/") + "/", pattern.lstrip("/"))
        )

        ts_jobs = 0
        zoom_tile_bounds: dict[str, dict[str, int]] = {}
        zoom_row_ranges: dict[str, dict[str, list[int]]] = {}
        z7_ranges = compute_z7_island_row_ranges() if max_local_z >= 7 else {}

        for local_z in range(0, max_local_z + 1):
            orig_z = orig_min_zoom + local_z
            b = bounds.get(str(orig_z)) or bounds.get(orig_z)
            if isinstance(b, dict):
                x_min_orig = int(b["x"]["min"])
                x_max_orig = int(b["x"]["max"])
                y_min_orig = int(b["y"]["min"])
                y_max_orig = int(b["y"]["max"])
            else:
                offset_tmp = 127 * (2**local_z)
                span_tmp = (2**local_z) - 1
                x_min_orig, x_max_orig = offset_tmp, offset_tmp + span_tmp
                y_min_orig, y_max_orig = offset_tmp, offset_tmp + span_tmp

            offset = 127 * (2**local_z)
            lx_min = x_min_orig - offset
            lx_max = x_max_orig - offset
            ly_min = y_min_orig - offset
            ly_max = y_max_orig - offset

            # Zoom 7 (32768px): usa máscara exata por linha da ilha (+ margem de oceano)
            if local_z == 7 and z7_ranges:
                zoom_row_ranges["7"] = z7_ranges
                for y_str, (rx_min, rx_max) in z7_ranges.items():
                    local_y = int(y_str)
                    orig_y = local_y + offset
                    for local_x in range(rx_min, rx_max + 1):
                        orig_x = local_x + offset
                        url = (
                            remote_pattern.replace("{z}", str(orig_z))
                            .replace("{x}", str(orig_x))
                            .replace("{y}", str(orig_y))
                        )
                        dest = TILES_DIR / slug / str(local_z) / str(local_x) / f"{local_y}.{ext}"
                        all_jobs.append((url, dest, slug))
                        ts_jobs += 1
                continue

            # Para z=6 (Day/Night) e z=5 (Night), recorta exatamente para a ilha de Leonida (+ margem)
            if local_z in ISLAND_LOCAL_BOUNDS and (local_z >= 6 or slug == "night"):
                ib = ISLAND_LOCAL_BOUNDS[local_z]
                lx_min = max(lx_min, ib["x_min"])
                lx_max = min(lx_max, ib["x_max"])
                ly_min = max(ly_min, ib["y_min"])
                ly_max = min(ly_max, ib["y_max"])

            zoom_tile_bounds[str(local_z)] = {
                "x_min": lx_min,
                "x_max": lx_max,
                "y_min": ly_min,
                "y_max": ly_max,
            }

            for local_x in range(lx_min, lx_max + 1):
                orig_x = local_x + offset
                for local_y in range(ly_min, ly_max + 1):
                    orig_y = local_y + offset
                    url = (
                        remote_pattern.replace("{z}", str(orig_z))
                        .replace("{x}", str(orig_x))
                        .replace("{y}", str(orig_y))
                    )
                    dest = TILES_DIR / slug / str(local_z) / str(local_x) / f"{local_y}.{ext}"
                    all_jobs.append((url, dest, slug))
                    ts_jobs += 1

        local_tile_sets.append(
            {
                "id": ts.get("id"),
                "name": name,
                "slug": slug,
                "local_template": f"tiles/{slug}/{{z}}/{{x}}/{{y}}.{ext}",
                "remote_pattern": remote_pattern,
                "extension": ext,
                "min_zoom": 0,
                "max_native_zoom": max_local_z,
                "max_zoom": max_local_z,
                "orig_min_zoom": orig_min_zoom,
                "tile_size": 256,
                "background_color": bg_color,
                "zoom_tile_bounds": zoom_tile_bounds,
                "zoom_row_ranges": zoom_row_ranges,
                "planned_tiles": ts_jobs,
            }
        )

    print(f"[INFO] Baixando {len(all_jobs)} tiles em paralelo (24 workers)...")
    ok_by_slug: dict[str, int] = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=24) as pool:
        future_map = {pool.submit(download_file, session, u, d): s for u, d, s in all_jobs}
        completed = 0
        for fut in concurrent.futures.as_completed(future_map):
            slug = future_map[fut]
            completed += 1
            if fut.result():
                ok_by_slug[slug] = ok_by_slug.get(slug, 0) + 1
            if completed % 300 == 0 or completed == len(all_jobs):
                print(f"       Progresso tiles: {completed}/{len(all_jobs)}")

    for ts_info in local_tile_sets:
        ts_info["downloaded_tiles"] = ok_by_slug.get(ts_info["slug"], 0)
        print(
            f"[OK] Tileset '{ts_info['name']}' (local_z 0..{ts_info['max_native_zoom']}): "
            f"{ts_info['downloaded_tiles']}/{ts_info['planned_tiles']} tiles disponíveis."
        )

    return local_tile_sets


def download_icon_atlas(session: requests.Session, raw: dict[str, Any]) -> dict[str, Any]:
    intercepted = raw.get("intercepted_json") or {}
    atlas_urls = [u for u in intercepted.keys() if "atlas.json" in u]
    if not atlas_urls:
        return {"image": None, "width": 0, "height": 0, "icons": {}}

    atlas_json_url = atlas_urls[0]
    atlas_raw = intercepted[atlas_json_url]
    base_url = atlas_json_url.rsplit("/", 1)[0] + "/"

    image_rel_path: str | None = None
    width = 0
    height = 0
    for candidate_name in ("atlas.png", "atlas.webp", "atlas@2x.png", "atlas@2x.webp"):
        cand_url = urljoin(base_url, candidate_name)
        dest = ASSETS_DIR / candidate_name
        if download_file(session, cand_url, dest):
            w, h = read_image_dimensions(dest)
            if w > 0 and h > 0:
                image_rel_path = f"assets/{candidate_name}"
                width, height = w, h
                print(f"[OK] Atlas de ícones baixado: {image_rel_path} ({width}x{height}px)")
                break

    icons: dict[str, dict[str, int]] = {}
    if isinstance(atlas_raw, dict):
        for key, val in atlas_raw.items():
            if not isinstance(val, dict):
                continue
            # Chaves do tipo "g.<slug>.a" -> extrai <slug>
            m = re.match(r"^g\.(.+?)\.[a-z0-9]+$", key)
            slug = m.group(1) if m else key
            if slug not in icons or key.endswith(".a"):
                icons[slug] = {
                    "x": int(val.get("x", 0)),
                    "y": int(val.get("y", 0)),
                    "width": int(val.get("width", 64)),
                    "height": int(val.get("height", 64)),
                    "pixelRatio": int(val.get("pixelRatio", 2)),
                }

    return {
        "source_url": atlas_json_url,
        "image": image_rel_path,
        "width": width,
        "height": height,
        "icons": icons,
    }


def download_leaflet_vendor(session: requests.Session) -> bool:
    ok_all = True
    for filename, url in LEAFLET_ASSETS.items():
        dest = VENDOR_DIR / filename
        ok = download_file(session, url, dest)
        ok_all = ok_all and ok
    if ok_all:
        print(f"[OK] Leaflet.js salvo localmente em {VENDOR_DIR} para modo 100% offline.")
    else:
        print("[AVISO] Não foi possível baixar todos os arquivos locais do Leaflet.")
    return ok_all


def build_clean_dataset(
    raw: dict[str, Any],
    local_tile_sets: list[dict[str, Any]],
    atlas_info: dict[str, Any],
) -> dict[str, Any]:
    md = raw["mapData"]
    mc = md.get("mapConfig") or {}
    map_info = md.get("map") or {}
    map_style = (md.get("styles") or {}).get("mapStyle") or {}

    # Normaliza categorias
    raw_cats = md.get("categories") or {}
    cats_iter = raw_cats.values() if isinstance(raw_cats, dict) else raw_cats
    categories: list[dict[str, Any]] = []
    for c in cats_iter:
        if not isinstance(c, dict):
            continue
        categories.append(
            {
                "id": c["id"],
                "group_id": c.get("group_id"),
                "title": c.get("title") or "Sem categoria",
                "icon": c.get("icon") or "@default",
                "color": (c.get("color") or "ff4d8d").lstrip("#"),
                "icon_color": (c.get("icon_color") or "").lstrip("#") or None,
                "description": c.get("description") or c.get("info") or "",
                "order": c.get("order", 0),
                "visible": bool(c.get("visible", True)),
                "locations_count": c.get("locations_count", 0),
            }
        )
    categories.sort(key=lambda item: (item.get("order", 0), item["title"].lower()))

    # Normaliza grupos
    groups: list[dict[str, Any]] = []
    for g in md.get("groups") or []:
        if not isinstance(g, dict):
            continue
        cat_ids = [c["id"] for c in (g.get("categories") or []) if isinstance(c, dict) and "id" in c]
        groups.append(
            {
                "id": g["id"],
                "title": g.get("title") or "Geral",
                "order": g.get("order", 0),
                "color": (g.get("color") or "").lstrip("#") or None,
                "category_ids": cat_ids,
            }
        )
    groups.sort(key=lambda item: (item.get("order", 0), item["title"].lower()))

    # Normaliza localizações (removendo objeto category duplicado para manter JSON leve)
    locations: list[dict[str, Any]] = []
    for loc in md.get("locations") or []:
        if not isinstance(loc, dict):
            continue
        media_clean = []
        for m in loc.get("media") or []:
            if isinstance(m, dict) and m.get("url"):
                media_clean.append(
                    {
                        "title": m.get("title") or "",
                        "type": m.get("type") or "image",
                        "url": m.get("url"),
                    }
                )
        locations.append(
            {
                "id": loc["id"],
                "category_id": loc.get("category_id"),
                "region_id": loc.get("region_id"),
                "title": loc.get("title") or "Localização",
                "description": loc.get("description") or "",
                "latitude": float(loc["latitude"]),
                "longitude": float(loc["longitude"]),
                "tags": loc.get("tags") or [],
                "media": media_clean,
            }
        )

    # Normaliza regiões (com centroide para rótulos no mapa)
    regions: list[dict[str, Any]] = []
    for reg in md.get("regions") or []:
        if not isinstance(reg, dict) or not reg.get("title"):
            continue
        clat, clng = compute_region_center(reg)
        if clat is None or clng is None:
            continue
        regions.append(
            {
                "id": reg["id"],
                "parent_region_id": reg.get("parent_region_id"),
                "title": reg["title"],
                "subtitle": reg.get("subtitle") or "",
                "latitude": round(clat, 6),
                "longitude": round(clng, 6),
            }
        )

    return {
        "source_url": raw.get("source_url", TARGET_URL),
        "map": {
            "id": map_info.get("id", 1100),
            "title": map_info.get("title", "Leonida"),
            "slug": map_info.get("slug", "leonida"),
            "start_lat": mc.get("start_lat", 0.55),
            "start_lng": mc.get("start_lng", -0.66),
            "initial_zoom": 3,
            "bounds": map_style.get("bounds", [-1.40625, 0, 0, 1.4061088]),
            "projection": "webmercator_tile8_127_127_to_crs_simple_256",
        },
        "tile_sets": local_tile_sets,
        "atlas": atlas_info,
        "groups": groups,
        "categories": categories,
        "regions": regions,
        "locations": locations,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Coletor MapGenie GTA 6 (Leonida)")
    parser.add_argument(
        "--from-existing",
        action="store_true",
        help="Reutiliza o gta6_dados.json bruto existente sem reabrir o Playwright.",
    )
    parser.add_argument(
        "--update-tiles",
        action="store_true",
        help="Baixa níveis adicionais de tiles (ex: zoom 6) e atualiza tile_sets preservando o gta6_dados.json traduzido.",
    )
    args = parser.parse_args()

    if args.update_tiles and OUTPUT_JSON.exists():
        print(f"[INFO] Atualizando tiles de alta resolução a partir de {OUTPUT_JSON} ...")
        dataset = json.loads(OUTPUT_JSON.read_text(encoding="utf-8"))
        session = requests.Session()
        session.headers.update(
            {
                "User-Agent": USER_AGENT,
                "Referer": TARGET_URL,
                "Origin": "https://mapgenie.io",
            }
        )
        # Probe rápido para verificar se há acesso à CDN de tiles antes de baixar milhares de arquivos
        try:
            probe = session.get("https://tiles.mapgenie.io/games/grand-theft-auto-6/leonida/day-v2/15/16320/16320.jpg", timeout=10, stream=True)
            probe.close()
            if probe.status_code != 200:
                print(f"[ERRO] Probe zoom 7 (orig_z=15) retornou HTTP {probe.status_code}.", file=sys.stderr)
                return 1
            print("[OK] Nível 7 (orig_z=15 / 32768x32768px) confirmado no MapGenie!")
        except Exception as exc:
            print(f"[ERRO] Sem acesso ao servidor de tiles: {exc}", file=sys.stderr)
            return 1
        # Reconstroi lista de tile_sets preservando nomes traduzidos
        existing_ts = dataset.get("tile_sets") or []
        source_ts = []
        for ts in existing_ts:
            orig_name = "Day" if ts.get("slug") == "day" else "Night" if ts.get("slug") == "night" else ts.get("name")
            source_ts.append(
                {
                    "id": ts.get("id"),
                    "name": orig_name,
                    "pattern": ts.get("remote_pattern"),
                    "extension": ts.get("extension", "jpg"),
                    "min_zoom": ts.get("orig_min_zoom", 8),
                    "tiles_max_zoom": 16,
                    "background_color": ts.get("background_color"),
                    "bounds": {},
                }
            )
        updated_ts = download_tiles_for_sets(session, source_ts, TILES_CDN_BASE)
        total_planned = sum(t.get("planned_tiles", 0) for t in updated_ts)
        total_avail = sum(t.get("downloaded_tiles", 0) for t in updated_ts)
        if total_planned == 0 or total_avail < int(total_planned * 0.95):
            print(
                f"[ERRO] Tiles incompletos ({total_avail}/{total_planned}). "
                "Verifique o acesso à rede; gta6_dados.json não foi alterado.",
                file=sys.stderr,
            )
            return 1
        # Preserva nomes traduzidos (ex: Dia / Noite)
        names_by_slug = {ts.get("slug"): ts.get("name") for ts in existing_ts}
        for ts in updated_ts:
            if ts["slug"] in names_by_slug:
                ts["name"] = names_by_slug[ts["slug"]]
        dataset["tile_sets"] = updated_ts
        OUTPUT_JSON.write_text(json.dumps(dataset, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        print(f"[SUCESSO] tile_sets atualizados em {OUTPUT_JSON.name} preservando tradução PT-BR.")
        return 0

    if args.from_existing and OUTPUT_JSON.exists():
        print(f"[INFO] Carregando dados brutos existentes de {OUTPUT_JSON} ...")
        raw = json.loads(OUTPUT_JSON.read_text(encoding="utf-8"))
        if "mapData" not in raw:
            print("[ERRO] O gta6_dados.json atual já está no formato processado. Execute sem --from-existing.")
            return 1
    else:
        try:
            raw = collect_via_playwright()
        except RuntimeError as exc:
            print(f"[ERRO] {exc}", file=sys.stderr)
            return 2

    session = requests.Session()
    session.headers.update(
        {
            "User-Agent": USER_AGENT,
            "Referer": TARGET_URL,
            "Origin": "https://mapgenie.io",
        }
    )
    for c in raw.get("cookies") or []:
        session.cookies.set(c["name"], c["value"], domain=c.get("domain"))

    tile_sets = (raw["mapData"].get("mapConfig") or {}).get("tile_sets") or []
    tiles_cdn_base = raw.get("tiles_cdn_url") or TILES_CDN_BASE

    local_tile_sets = download_tiles_for_sets(session, tile_sets, tiles_cdn_base)
    total_downloaded_tiles = sum(ts.get("downloaded_tiles", 0) for ts in local_tile_sets)
    if total_downloaded_tiles == 0:
        print("[ERRO] Nenhum tile pôde ser baixado (verifique acesso à rede). Abortando sem sobrescrever gta6_dados.json.", file=sys.stderr)
        return 1

    atlas_info = download_icon_atlas(session, raw)
    download_leaflet_vendor(session)

    dataset = build_clean_dataset(raw, local_tile_sets, atlas_info)
    OUTPUT_JSON.write_text(json.dumps(dataset, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    size_kb = OUTPUT_JSON.stat().st_size / 1024
    print(
        f"[SUCESSO] {OUTPUT_JSON.name} gerado ({size_kb:.1f} KB) | "
        f"{len(dataset['locations'])} localizações | "
        f"{len(dataset['categories'])} categorias | "
        f"{len(dataset['groups'])} grupos | "
        f"{len(dataset['regions'])} regiões."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
