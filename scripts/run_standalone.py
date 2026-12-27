#!/usr/bin/env python3
"""Serve the dependency-free Infusion Studio on loopback only."""

from __future__ import annotations

import argparse
import functools
import http.server
import socketserver
import threading
import webbrowser
from pathlib import Path


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format: str, *args: object) -> None:  # noqa: A002
        print(f"[infusion-studio] {self.address_string()} - {format % args}")


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--no-browser", action="store_true", help="Do not open the default browser.")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    root = Path(__file__).resolve().parents[1] / "standalone"
    if not (root / "index.html").is_file():
        raise SystemExit(f"Standalone build not found at {root}")

    handler = functools.partial(QuietHandler, directory=str(root))
    socketserver.TCPServer.allow_reuse_address = True
    with http.server.ThreadingHTTPServer(("127.0.0.1", args.port), handler) as server:
        url = f"http://127.0.0.1:{args.port}/"
        print("LLM Data Infusion Studio — zero-install build")
        print(f"Serving: {url}")
        print("Storage: browser localStorage")
        print("Press Ctrl+C to stop.\n")
        if not args.no_browser:
            threading.Timer(0.45, lambda: webbrowser.open_new_tab(url)).start()
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            print("\nStopped.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
