"""
Tradutor em lote para Português do Brasil (PT-BR) do arquivo gta6_dados.json.

Funcionalidades:
- Cria automaticamente o backup gta6_dados_en.json antes de modificar gta6_dados.json.
- Usa glossário curado de termos de GTA 6 + tradução em lote com deduplicação,
  paralelismo e cache persistente em disco (cache_traducao_ptbr.json).
- Preserva integralmente IDs, coordenadas (latitude/longitude), ícones, cores,
  estrutura de tiles/atlas e links Markdown.
"""

from __future__ import annotations

import concurrent.futures
import json
import re
import shutil
import sys
import time
from pathlib import Path
from typing import Any

import requests

BASE_DIR = Path(__file__).resolve().parent
DATA_FILE = BASE_DIR / "gta6_dados.json"
BACKUP_EN_FILE = BASE_DIR / "gta6_dados_en.json"
CACHE_FILE = BASE_DIR / "cache_traducao_ptbr.json"

TRANSLATE_URL = "https://translate.googleapis.com/translate_a/single"

# Glossário curado para termos principais (grupos, categorias e rótulos comuns de GTA 6)
GLOSSARY_PTBR: dict[str, str] = {
    # Grupos
    "Points of Interest": "Pontos de Interesse",
    "Sports": "Esportes",
    "Activities": "Atividades",
    "Stunts": "Manobras",
    "Robberies": "Assaltos",
    "Vehicles": "Veículos",
    "Style": "Estilo",
    "Food & Drink": "Comida e Bebida",
    "Exploration": "Exploração",
    "Kenton's Treasures": "Tesouros de Kenton",
    "Racing": "Corridas",
    "Collectible Cards": "Cartas Colecionáveis",
    "WAiNK Locations": "Locais WAiNK",
    "AHOL Street Art - Geographies of Trash": "Arte de Rua AHOL - Geografias do Lixo",
    "Illegal Operations": "Operações Ilegais",
    # Categorias muito frequentes / termos de jogo
    "ATM": "Caixa Eletrônico (ATM)",
    "ATM (Towable)": "Caixa Eletrônico (Rebocável)",
    "Ammu-Nation": "Ammu-Nation",
    "Gym": "Academia",
    "Club": "Boate / Clube",
    "Bar": "Bar",
    "Barber": "Barbearia",
    "Bank": "Banco",
    "Big Bank": "Banco Grande",
    "Base Jump": "Salto de Paraquedas (Base Jump)",
    "Basketball Hoop": "Cesta de Basquete",
    "Golf Course": "Campo de Golfe",
    "Mini-Golf Course": "Campo de Minigolfe",
    "Pool Table": "Mesa de Sinuca",
    "Meditation Spot": "Ponto de Meditação",
    "Shooting Range": "Estande de Tiro",
    "Arcade Machine": "Máquina de Fliperama",
    "Bus Stop": "Ponto de Ônibus",
    "Car Wash": "Lava-Jato",
    "Convenience Store": "Loja de Conveniência",
    "Electric Charger": "Carregador Elétrico",
    "Fast Food": "Fast Food",
    "Ferry Terminal": "Terminal de Balsas",
    "Fishing Hotspot": "Ponto de Pesca",
    "Gas Station": "Posto de Combustível",
    "Safehouse": "Abrigo",
    "Safe House": "Abrigo",
    "Stunt Jump": "Salto Único",
    "Garage": "Garagem",
    "Boat": "Barco",
    "Helicopter": "Helicóptero",
    "Plane": "Avião",
    "Motorcycle": "Motocicleta",
    "Bicycle": "Bicicleta",
    "Day": "Dia",
    "Night": "Noite",
    "Leonida": "Leonida",
    "Vice City": "Vice City",
    "Vice Beach": "Vice Beach",
    "Port VC": "Porto de Vice City",
    "Downtown": "Centro (Downtown)",
}

URL_PATTERN = re.compile(r"https?://[^\s)\]>]+")
TOKEN_RE = re.compile(r"⟪\s*(\d+)\s*⟫")


def protect_urls(text: str) -> tuple[str, dict[str, str]]:
    """Substitui URLs por placeholders para o tradutor não alterar links."""
    mapping: dict[str, str] = {}

    def _repl(match: re.Match[str]) -> str:
        key = f"__URL{len(mapping)}__"
        mapping[key] = match.group(0)
        return key

    return URL_PATTERN.sub(_repl, text), mapping


def restore_urls(text: str, mapping: dict[str, str]) -> str:
    for key, original in mapping.items():
        text = text.replace(key, original)
    return text


def clean_markdown_spacing(text: str) -> str:
    """Corrige espaços e quebras de linha ao redor de **negrito** após tradução."""
    text = re.sub(r"\*\*\s+([^*\n]+?)\s+\*\*", r"**\1**", text)
    text = re.sub(r"\*\*\s+([^*\n]+?)\*\*", r"**\1**", text)
    text = re.sub(r"\*\*([^*\n]+?)\s+\*\*", r"**\1**", text)
    # Garante espaço após rótulos em negrito terminados em ":" (ex: **Custo:**$10 -> **Custo:** $10)
    text = re.sub(r"(\*\*[^*\n]+:\*\*)([^\s\n*])", r"\1 \2", text)
    # Garante quebra de linha antes de um novo rótulo **Campo:** colado no texto anterior
    text = re.sub(r"([^\n\s])(\*\*[^*\n]+:\*\*)", r"\1\n\n\2", text)
    return text.strip()


def translate_raw(session: requests.Session, text: str, retries: int = 3) -> str | None:
    params = {
        "client": "gtx",
        "sl": "en",
        "tl": "pt",
        "dt": "t",
    }
    for attempt in range(retries):
        try:
            resp = session.post(TRANSLATE_URL, params=params, data={"q": text}, timeout=25)
            if resp.status_code == 200:
                payload = resp.json()
                if isinstance(payload, list) and payload and isinstance(payload[0], list):
                    return "".join(part[0] for part in payload[0] if isinstance(part, list) and part and part[0])
            if resp.status_code in (429, 500, 502, 503, 504):
                time.sleep(1.2 * (attempt + 1))
        except Exception:
            time.sleep(0.8 * (attempt + 1))
    return None


def translate_single(session: requests.Session, text: str) -> str:
    if not text or not text.strip():
        return text
    if text in GLOSSARY_PTBR:
        return GLOSSARY_PTBR[text]
    protected, url_map = protect_urls(text)
    translated = translate_raw(session, protected)
    if not translated:
        return text
    return clean_markdown_spacing(restore_urls(translated, url_map))


def translate_batch(items: list[str]) -> dict[str, str]:
    """Traduz um lote de strings únicas em uma única requisição HTTP com fallback individual."""
    session = requests.Session()
    session.headers.update(
        {
            "User-Agent": (
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
            )
        }
    )

    if len(items) == 1:
        return {items[0]: translate_single(session, items[0])}

    # Monta payload delimitado com marcadores numéricos seguros
    url_maps: list[dict[str, str]] = []
    chunks: list[str] = []
    for idx, original in enumerate(items):
        protected, umap = protect_urls(original)
        url_maps.append(umap)
        chunks.append(f"⟪{idx}⟫\n{protected}")

    joined = "\n\n".join(chunks)
    translated_blob = translate_raw(session, joined)

    result: dict[str, str] = {}
    if translated_blob:
        matches = list(TOKEN_RE.finditer(translated_blob))
        if len(matches) == len(items):
            parsed_ok = True
            temp: dict[int, str] = {}
            for i, m in enumerate(matches):
                idx = int(m.group(1))
                start = m.end()
                end = matches[i + 1].start() if i + 1 < len(matches) else len(translated_blob)
                segment = translated_blob[start:end].strip()
                if idx != i:
                    parsed_ok = False
                    break
                temp[idx] = segment
            if parsed_ok and len(temp) == len(items):
                for idx, original in enumerate(items):
                    restored = clean_markdown_spacing(restore_urls(temp[idx], url_maps[idx]))
                    result[original] = restored or original
                return result

    # Fallback: divide o lote ao meio se for grande, ou traduz item a item
    if len(items) > 4:
        mid = len(items) // 2
        res_left = translate_batch(items[:mid])
        res_right = translate_batch(items[mid:])
        res_left.update(res_right)
        return res_left

    for original in items:
        result[original] = translate_single(session, original)
    return result


def build_batches(strings: list[str], max_chars: int = 3400, max_items: int = 35) -> list[list[str]]:
    batches: list[list[str]] = []
    current: list[str] = []
    current_len = 0

    for s in strings:
        slen = len(s) + 12
        if current and (current_len + slen > max_chars or len(current) >= max_items):
            batches.append(current)
            current = []
            current_len = 0
        current.append(s)
        current_len += slen

    if current:
        batches.append(current)
    return batches


def should_skip_translation(text: str) -> bool:
    """Pula strings vazias, puramente numéricas ou símbolos curtos sem palavras."""
    s = (text or "").strip()
    if not s:
        return True
    if not re.search(r"[A-Za-z]{2,}", s):
        return True
    return False


def collect_unique_strings(data: dict[str, Any]) -> list[str]:
    unique: set[str] = set()

    for g in data.get("groups") or []:
        if g.get("title"):
            unique.add(g["title"])

    for c in data.get("categories") or []:
        if c.get("title"):
            unique.add(c["title"])
        if c.get("description"):
            unique.add(c["description"])

    for r in data.get("regions") or []:
        if r.get("title"):
            unique.add(r["title"])
        if r.get("subtitle"):
            unique.add(r["subtitle"])

    for loc in data.get("locations") or []:
        if loc.get("title"):
            unique.add(loc["title"])
        if loc.get("description"):
            unique.add(loc["description"])

    for ts in data.get("tile_sets") or []:
        if ts.get("name"):
            unique.add(ts["name"])

    return sorted(s for s in unique if not should_skip_translation(s))


def load_cache() -> dict[str, str]:
    if CACHE_FILE.exists():
        try:
            data = json.loads(CACHE_FILE.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                return data
        except Exception:
            pass
    return {}


def save_cache(cache: dict[str, str]) -> None:
    CACHE_FILE.write_text(json.dumps(cache, ensure_ascii=False, indent=2), encoding="utf-8")


def main() -> int:
    if not DATA_FILE.exists():
        print(f"[ERRO] Arquivo não encontrado: {DATA_FILE}", file=sys.stderr)
        return 1

    # 1. Garante backup do original em inglês
    if not BACKUP_EN_FILE.exists():
        shutil.copy2(DATA_FILE, BACKUP_EN_FILE)
        print(f"[OK] Backup original em inglês salvo em {BACKUP_EN_FILE.name}")
    else:
        print(f"[INFO] Usando backup original existente: {BACKUP_EN_FILE.name}")

    data = json.loads(BACKUP_EN_FILE.read_text(encoding="utf-8"))
    all_strings = collect_unique_strings(data)
    print(f"[INFO] Total de strings únicas para traduzir: {len(all_strings)}")

    cache = load_cache()
    # Aplica glossário curado com prioridade máxima
    for src, dst in GLOSSARY_PTBR.items():
        cache[src] = dst

    pending = [s for s in all_strings if s not in cache]
    print(f"[INFO] Já em cache/glossário: {len(all_strings) - len(pending)} | Pendentes: {len(pending)}")

    if pending:
        # Teste rápido de conectividade antes de disparar os lotes
        probe_session = requests.Session()
        if not translate_raw(probe_session, "Points of Interest", retries=1):
            print("[ERRO] Sem acesso ao serviço de tradução. Verifique sua conexão de rede.", file=sys.stderr)
            return 1

        batches = build_batches(pending, max_chars=3400, max_items=35)
        print(f"[INFO] Traduzindo {len(pending)} strings em {len(batches)} lotes paralelos (8 workers)...")
        t0 = time.time()
        completed_batches = 0
        translated_now = 0

        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
            futures = [pool.submit(translate_batch, b) for b in batches]
            for fut in concurrent.futures.as_completed(futures):
                batch_map = fut.result()
                cache.update(batch_map)
                completed_batches += 1
                translated_now += len(batch_map)
                if completed_batches % 25 == 0 or completed_batches == len(batches):
                    save_cache(cache)
                    elapsed = time.time() - t0
                    print(
                        f"       Lotes: {completed_batches}/{len(batches)} "
                        f"({translated_now}/{len(pending)} strings em {elapsed:.1f}s)"
                    )

        # Reaplica glossário curado para garantir prioridade total
        for src, dst in GLOSSARY_PTBR.items():
            cache[src] = dst
        save_cache(cache)

    # Verifica se houve tradução efetiva (protege contra execução sem rede)
    sample_check = [s for s in pending[:30] if cache.get(s, s) != s]
    if pending and len(sample_check) == 0:
        print(
            "[ERRO] Nenhuma string pendente foi traduzida (verifique acesso à rede). "
            "gta6_dados.json não foi sobrescrito.",
            file=sys.stderr,
        )
        return 1

    def tr(val: str | None) -> str:
        if not val:
            return val or ""
        return clean_markdown_spacing(cache.get(val, val))

    # 2. Aplica traduções mantendo IDs, coordenadas, ícones e toda estrutura intacta
    for g in data.get("groups") or []:
        g["title"] = tr(g.get("title"))

    for c in data.get("categories") or []:
        c["title"] = tr(c.get("title"))
        if c.get("description"):
            c["description"] = tr(c.get("description"))

    for r in data.get("regions") or []:
        r["title"] = tr(r.get("title"))
        if r.get("subtitle"):
            r["subtitle"] = tr(r.get("subtitle"))

    for loc in data.get("locations") or []:
        loc["title"] = tr(loc.get("title"))
        if loc.get("description"):
            loc["description"] = tr(loc.get("description"))

    for ts in data.get("tile_sets") or []:
        if ts.get("name"):
            ts["name"] = tr(ts.get("name"))

    data["locale"] = "pt-BR"

    DATA_FILE.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(
        f"[SUCESSO] {DATA_FILE.name} traduzido para PT-BR ({DATA_FILE.stat().st_size / 1024:.1f} KB) | "
        f"grupos={len(data['groups'])} | categorias={len(data['categories'])} | "
        f"regiões={len(data['regions'])} | localizações={len(data['locations'])}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
