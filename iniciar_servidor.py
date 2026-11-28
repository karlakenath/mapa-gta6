"""Servidor HTTP local multithread para abrir o Mapa Interativo de GTA 6 offline.

Compatível com python e pythonw (sem console). Se a porta 8000 já estiver em uso,
apenas abre o endereço no navegador sem erro nem travamento.
"""

from __future__ import annotations

import functools
import http.server
import socket
import sys
import webbrowser
from pathlib import Path

HOST = "127.0.0.1"
PORT = 8000
URL = f"http://{HOST}:{PORT}/index.html"
BASE_DIR = Path(__file__).resolve().parent


class SilentHandler(http.server.SimpleHTTPRequestHandler):
    """Evita erro quando executado via pythonw (onde sys.stderr é None)."""

    def log_message(self, format: str, *args) -> None:
        if sys.stderr is not None:
            try:
                super().log_message(format, *args)
            except Exception:
                pass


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

    handler = functools.partial(SilentHandler, directory=str(BASE_DIR))

    try:
        httpd = http.server.ThreadingHTTPServer((HOST, PORT), handler)
    except OSError:
        # Condição de corrida: outro processo abriu a porta no mesmo instante
        webbrowser.open(URL)
        return

    safe_print(f"Servidor do Mapa GTA 6 (Leonida) rodando em {URL}")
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
