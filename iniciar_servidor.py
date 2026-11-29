"""Servidor HTTP local multithread para abrir o Mapa Interativo de GTA 6 offline.

Compatível com python e pythonw (sem console).
- Se a porta 8000 já estiver em uso, apenas abre o endereço no navegador sem erro.
- Disponibiliza rotas locais para backup automático contínuo:
    GET  /api/backup -> retorna progresso_backup.json (para restaurar se localStorage estiver vazio)
    POST /api/backup -> sobrescreve progresso_backup.json de forma atômica na raiz do projeto
"""

from __future__ import annotations

import functools
import http.server
import json
import os
import socket
import sys
import webbrowser
from datetime import datetime
from pathlib import Path
from urllib.parse import urlparse

HOST = "127.0.0.1"
PORT = 8000
URL = f"http://{HOST}:{PORT}/index.html"
BASE_DIR = Path(__file__).resolve().parent
BACKUP_FILE = BASE_DIR / "progresso_backup.json"
MAX_BACKUP_BYTES = 10 * 1024 * 1024  # 10 MB de limite de segurança


class MapServerHandler(http.server.SimpleHTTPRequestHandler):
    """Serve arquivos estáticos do mapa e expõe /api/backup (GET/POST)."""

    def log_message(self, format: str, *args) -> None:
        if sys.stderr is not None:
            try:
                super().log_message(format, *args)
            except Exception:
                pass

    def _send_json(self, status: int, payload: dict) -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path == "/api/backup":
            if not BACKUP_FILE.exists():
                self._send_json(200, {"ok": True, "exists": False, "completed_ids": [], "notes": {}})
                return
            try:
                content = json.loads(BACKUP_FILE.read_text(encoding="utf-8"))
                content["exists"] = True
                self._send_json(200, content)
            except Exception as exc:
                self._send_json(500, {"ok": False, "error": f"Falha ao ler backup: {exc}"})
            return

        super().do_GET()

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path != "/api/backup":
            self._send_json(404, {"ok": False, "error": "Rota não encontrada."})
            return

        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self._send_json(400, {"ok": False, "error": "Content-Length inválido."})
            return

        if length <= 0 or length > MAX_BACKUP_BYTES:
            self._send_json(400, {"ok": False, "error": "Tamanho de payload inválido."})
            return

        try:
            body = self.rfile.read(length)
            data = json.loads(body.decode("utf-8"))
            if not isinstance(data, dict):
                raise ValueError("Payload JSON deve ser um objeto.")

            now_iso = datetime.now().isoformat(timespec="seconds")
            data["server_saved_at"] = now_iso

            # Escrita atômica para evitar corrupção de arquivo
            tmp_file = BACKUP_FILE.with_suffix(".json.tmp")
            tmp_file.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
            os.replace(tmp_file, BACKUP_FILE)

            self._send_json(
                200,
                {
                    "ok": True,
                    "file": BACKUP_FILE.name,
                    "saved_at": now_iso,
                },
            )
        except Exception as exc:
            self._send_json(400, {"ok": False, "error": str(exc)})


def is_port_in_use(host: str, port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.settimeout(0.5)
        return sock.connect_ex((host, port)) == 0


def safe_print(msg: str) -> None:
    if sys.stdout is not None:
        try:
            print(msg)
        except Exception:
            pass


def main() -> None:
    if is_port_in_use(HOST, PORT):
        safe_print(f"Servidor já está ativo em {URL}. Abrindo navegador...")
        webbrowser.open(URL)
        return

    handler = functools.partial(MapServerHandler, directory=str(BASE_DIR))

    try:
        httpd = http.server.ThreadingHTTPServer((HOST, PORT), handler)
    except OSError:
        webbrowser.open(URL)
        return

    safe_print(f"Servidor do Mapa GTA 6 (Leonida) rodando em {URL}")
    safe_print(f"Backup automático contínuo ativo em {BACKUP_FILE}")
    safe_print("Pressione Ctrl+C para encerrar.")

    try:
        webbrowser.open(URL)
    except Exception:
        pass

    try:
        with httpd:
            httpd.serve_forever()
    except KeyboardInterrupt:
        safe_print("\nServidor encerrado.")


if __name__ == "__main__":
    main()
