"""Servidor HTTP local multithread + lançador em modo aplicativo para o Mapa de GTA 6.

Compatível com python e pythonw (sem console).
- Abre o mapa em uma janela própria de aplicativo (sem barra de endereços e sem abas)
  via Microsoft Edge ou Google Chrome (--app=http://127.0.0.1:8000/index.html --start-maximized),
  associando o ícone icone_gta6.ico e maximizando a janela via API Win32.
- Se a porta 8000 já estiver em uso, apenas abre a janela do aplicativo e encerra sem travar.
- Rotas locais para backup automático contínuo:
    GET  /api/backup -> retorna progresso_backup.json
    POST /api/backup -> sobrescreve progresso_backup.json de forma atômica
"""

from __future__ import annotations

import ctypes
import functools
import http.server
import json
import os
import shutil
import socket
import subprocess
import sys
import threading
import time
import webbrowser
from datetime import datetime
from pathlib import Path
from urllib.parse import urlparse

HOST = "127.0.0.1"
PORT = 8000
URL = f"http://{HOST}:{PORT}/index.html"
BASE_DIR = Path(__file__).resolve().parent
BACKUP_FILE = BASE_DIR / "progresso_backup.json"
ICON_FILE = BASE_DIR / "icone_gta6.ico"
WINDOW_TITLE_MATCH = "Mapa GTA 6"
MAX_BACKUP_BYTES = 10 * 1024 * 1024  # 10 MB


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


def find_app_browser() -> str | None:
    """Localiza Microsoft Edge ou Google Chrome instalado no Windows."""
    local_app = os.environ.get("LOCALAPPDATA", "")
    prog_files = os.environ.get("PROGRAMFILES", r"C:\Program Files")
    prog_files_x86 = os.environ.get("PROGRAMFILES(X86)", r"C:\Program Files (x86)")

    candidates = [
        Path(prog_files_x86) / "Microsoft" / "Edge" / "Application" / "msedge.exe",
        Path(prog_files) / "Microsoft" / "Edge" / "Application" / "msedge.exe",
        Path(local_app) / "Microsoft" / "Edge" / "Application" / "msedge.exe",
        Path(prog_files) / "Google" / "Chrome" / "Application" / "chrome.exe",
        Path(prog_files_x86) / "Google" / "Chrome" / "Application" / "chrome.exe",
        Path(local_app) / "Google" / "Chrome" / "Application" / "chrome.exe",
    ]

    for path in candidates:
        if path.exists():
            return str(path)

    for exe_name in ("msedge", "chrome"):
        found = shutil.which(exe_name)
        if found:
            return found

    return None


def apply_window_icon_and_maximize(timeout_sec: float = 10.0) -> bool:
    """Encontra a janela do aplicativo 'Mapa GTA 6', maximiza e aplica icone_gta6.ico."""
    if sys.platform != "win32":
        return False

    try:
        user32 = ctypes.windll.user32
        WM_SETICON = 0x0080
        ICON_SMALL = 0
        ICON_BIG = 1
        IMAGE_ICON = 1
        LR_LOADFROMFILE = 0x0010
        SW_MAXIMIZE = 3

        WNDENUMPROC = ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)

        hicon_small = None
        hicon_big = None
        if ICON_FILE.exists():
            ico_str = str(ICON_FILE)
            hicon_small = user32.LoadImageW(None, ico_str, IMAGE_ICON, 16, 16, LR_LOADFROMFILE)
            hicon_big = user32.LoadImageW(None, ico_str, IMAGE_ICON, 64, 64, LR_LOADFROMFILE)

        deadline = time.time() + timeout_sec
        applied_hwnd = None

        while time.time() < deadline:
            found_hwnds: list[int] = []

            def _enum_cb(hwnd, _lparam):
                if user32.IsWindowVisible(hwnd):
                    length = user32.GetWindowTextLengthW(hwnd)
                    if length > 0:
                        buf = ctypes.create_unicode_buffer(length + 1)
                        user32.GetWindowTextW(hwnd, buf, length + 1)
                        if WINDOW_TITLE_MATCH in buf.value:
                            found_hwnds.append(hwnd)
                return True

            user32.EnumWindows(WNDENUMPROC(_enum_cb), 0)

            if found_hwnds:
                hwnd = found_hwnds[0]
                if hicon_small:
                    user32.SendMessageW(hwnd, WM_SETICON, ICON_SMALL, hicon_small)
                if hicon_big:
                    user32.SendMessageW(hwnd, WM_SETICON, ICON_BIG, hicon_big)
                user32.ShowWindow(hwnd, SW_MAXIMIZE)
                user32.SetForegroundWindow(hwnd)
                applied_hwnd = hwnd
                break

            time.sleep(0.25)

        return applied_hwnd is not None
    except Exception:
        return False


def open_in_app_window(wait_for_window_style: bool = False) -> bool:
    """Abre o mapa em modo aplicativo (--app) maximizado com icone_gta6.ico."""
    browser = find_app_browser()
    if not browser:
        webbrowser.open(URL)
        return False

    cmd = [
        browser,
        f"--app={URL}",
        "--start-maximized",
        "--new-window",
    ]

    creationflags = 0
    if sys.platform == "win32":
        creationflags = getattr(subprocess, "DETACHED_PROCESS", 0) | getattr(
            subprocess, "CREATE_NEW_PROCESS_GROUP", 0
        )

    try:
        subprocess.Popen(cmd, cwd=str(BASE_DIR), creationflags=creationflags)
    except Exception:
        webbrowser.open(URL)
        return False

    if wait_for_window_style:
        apply_window_icon_and_maximize(timeout_sec=10.0)
    else:
        threading.Thread(target=apply_window_icon_and_maximize, args=(10.0,), daemon=True).start()
    return True


def main() -> None:
    if is_port_in_use(HOST, PORT):
        safe_print(f"Servidor já está ativo em {URL}. Abrindo janela do aplicativo...")
        open_in_app_window(wait_for_window_style=True)
        return

    handler = functools.partial(MapServerHandler, directory=str(BASE_DIR))

    try:
        httpd = http.server.ThreadingHTTPServer((HOST, PORT), handler)
    except OSError:
        open_in_app_window(wait_for_window_style=True)
        return

    safe_print(f"Servidor do Mapa GTA 6 (Leonida) rodando em {URL}")
    safe_print(f"Backup automático contínuo ativo em {BACKUP_FILE}")
    safe_print("Pressione Ctrl+C para encerrar.")

    # Inicia a janela do aplicativo em paralelo assim que o servidor estiver escutando
    threading.Thread(target=open_in_app_window, args=(False,), daemon=True).start()

    try:
        with httpd:
            httpd.serve_forever()
    except KeyboardInterrupt:
        safe_print("\nServidor encerrado.")


if __name__ == "__main__":
    main()
