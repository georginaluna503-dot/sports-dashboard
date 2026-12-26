#!/usr/bin/env python3
"""Fly.io fallback HTTP service for sportsdataverse-py.

Runs the same routing and collection code as the Cloudflare Python Worker,
backed by SQLite on a Fly volume. Deploy this service as the fallback URL for
the dashboard when the primary Worker or its D1 database is unavailable.
"""

import asyncio
import gzip
import hashlib
import json
import os
import sys
import threading
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE / "src"))

import service  # noqa: E402
import sqlite_store  # noqa: E402
import storage  # noqa: E402


def make_env(db, environ=None):
    source = os.environ if environ is None else environ
    return {
        "DB": db,
        "COLLECTOR_TOKEN": str(source.get("COLLECTOR_TOKEN") or "").strip(),
        "ESPN_LEAGUES": source.get("ESPN_LEAGUES") or "",
        "ESPN_MAX_LEAGUES_PER_RUN": source.get("ESPN_MAX_LEAGUES_PER_RUN") or "3",
        "ESPN_SITE_BASE_URL": source.get("ESPN_SITE_BASE_URL") or "",
        "MODELING_DATA_LIMIT": source.get("MODELING_DATA_LIMIT") or "500",
    }


def _fetch_json_sync(url):
    request = urllib.request.Request(url, headers=service.upstream_headers())
    with urllib.request.urlopen(request, timeout=20) as response:
        status = int(response.status)
        body = response.read().decode("utf-8", "replace")
    if status < 200 or status >= 300:
        raise RuntimeError(f"HTTP {status} from {url}")
    try:
        return json.loads(body)
    except Exception as exc:
        raise RuntimeError(f"Invalid JSON from {url}: {exc}")


async def fetch_json(url):
    return await asyncio.to_thread(_fetch_json_sync, url)


def _header_dict(headers):
    out = {}
    for name, value in dict(headers or {}).items():
        out[str(name).lower()] = value
    return out


async def handle_request(method, path, query, headers, body, env):
    status, payload = await service.route(
        method,
        path,
        query,
        headers,
        body,
        env,
        fetch_json,
    )
    response_headers = {"content-type": "application/json; charset=utf-8"}
    response_headers.update(service.cors_headers())
    is_snapshot = str(path or "").rstrip("/") in ("/snapshot.json", "/v1/snapshot.json", "/api/snapshot")
    if payload is None:
        return status, b"", response_headers
    body = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    if is_snapshot:
        response_headers["cache-control"] = "public, max-age=30, stale-while-revalidate=120"
        etag = '"' + hashlib.sha256(body).hexdigest()[:32] + '"'
        response_headers["etag"] = etag
        if str(headers.get("if-none-match") or "") == etag:
            return 304, b"", response_headers
    accept = str(headers.get("accept-encoding") or "").lower()
    if "gzip" in accept and len(body) >= 512:
        body = gzip.compress(body, compresslevel=6)
        response_headers["content-encoding"] = "gzip"
        response_headers["vary"] = "Accept-Encoding"
    return status, body, response_headers


class FallbackHandler(BaseHTTPRequestHandler):
    env = None
    server_version = "sportsdataverse-py-fly/1.0"

    def _respond(self, status, body, headers):
        self.send_response(status)
        for name, value in headers.items():
            self.send_header(name, value)
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        if body:
            self.wfile.write(body)

    def _handle(self, method):
        parsed = urlparse(self.path)
        raw_body = b""
        try:
            length = int(self.headers.get("content-length") or 0)
        except ValueError:
            length = 0
        if length > 0:
            raw_body = self.rfile.read(min(length, 4 * 1024 * 1024))
        body = None
        if raw_body and method == "POST":
            try:
                body = json.loads(raw_body.decode("utf-8"))
            except Exception:
                body = None
        headers = _header_dict(self.headers)
        env = self.env
        try:
            status, response_body, response_headers = asyncio.run(
                handle_request(
                    method,
                    parsed.path,
                    parsed.query or "",
                    headers,
                    body,
                    env,
                )
            )
        except Exception as exc:
            status = 500
            response_body = json.dumps({"error": "Internal server error"}).encode("utf-8")
            response_headers = {"content-type": "application/json; charset=utf-8"}
            response_headers.update(service.cors_headers())
            print(f"sportsdataverse-py fly request failed: {exc!r}", flush=True)
        self._respond(status, response_body, response_headers)

    def do_GET(self):
        self._handle("GET")

    def do_POST(self):
        self._handle("POST")

    def do_OPTIONS(self):
        self._handle("OPTIONS")

    def log_message(self, fmt, *args):
        if os.environ.get("FLY_QUIET_LOGS") != "1":
            super().log_message(fmt, *args)


def create_server(host, port, db, environ=None):
    env = make_env(db, environ)
    handler = type("BoundFallbackHandler", (FallbackHandler,), {"env": env})
    return ThreadingHTTPServer((host, int(port)), handler)


def collection_loop(env, interval_seconds, stop_event, log=print):
    while not stop_event.is_set():
        try:
            summary = asyncio.run(service.collect_all(env, fetch_json))
            log("sportsdataverse-py fly collect: " + json.dumps(summary)[:1200])
        except Exception as exc:
            log(f"sportsdataverse-py fly collect failed: {exc!r}")
        if stop_event.wait(interval_seconds):
            return


def main():
    sqlite_path = os.environ.get("SQLITE_PATH") or str(HERE / "sportsdataverse_fallback.sqlite")
    Path(sqlite_path).parent.mkdir(parents=True, exist_ok=True)
    db = sqlite_store.SqliteDB(sqlite_path)
    port = int(os.environ.get("PORT") or "8080")
    host = os.environ.get("HOST") or "0.0.0.0"
    server = create_server(host, port, db)
    env = server.RequestHandlerClass.env
    stop_event = threading.Event()
    interval = 0
    try:
        interval = int(os.environ.get("COLLECT_INTERVAL_SECONDS") or "0")
    except ValueError:
        interval = 0
    if interval > 0 and str(os.environ.get("FLY_COLLECT_ENABLED") or "1") != "0":
        thread = threading.Thread(
            target=collection_loop,
            args=(env, interval, stop_event),
            daemon=True,
            name="fly-collector",
        )
        thread.start()
    print(
        f"sportsdataverse-py fly fallback listening on {host}:{port} with SQLite at {sqlite_path}",
        flush=True,
    )
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        stop_event.set()
        server.server_close()
        db.close()


if __name__ == "__main__":
    main()
