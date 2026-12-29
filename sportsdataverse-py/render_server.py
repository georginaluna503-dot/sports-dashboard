"""Render Python web service for sportsdataverse-py.

Runs the same collector and HTTP routes as the Cloudflare Python Worker, but
stores snapshots in a local SQLite file on Render. When local data is empty or
a read fails, GET reads fall back to the Cloudflare Python Worker. The
Cloudflare Worker can also fall back to this service when its D1 read fails.
"""

import asyncio
import hashlib
import json
import os
import sys
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

SRC = Path(__file__).resolve().parent / "src"
if str(SRC) not in sys.path:
    sys.path.insert(0, str(SRC))

import service  # noqa: E402
import sqlite_store  # noqa: E402
import storage  # noqa: E402

DEFAULT_CLOUDFLARE_FALLBACK_URL = "https://sportsdataverse-py.georginaluna503.workers.dev"
READ_PATHS = ("/snapshot.json", "/v1/snapshot.json", "/api/snapshot", "/v1/modeling-data", "/v1/ticks")
SNAPSHOT_PATHS = ("/snapshot.json", "/v1/snapshot.json", "/api/snapshot")
MAX_BODY_BYTES = 1024 * 1024


def _int_env(name, default, minimum, maximum):
    raw = os.environ.get(name)
    if raw is None or str(raw).strip() == "":
        return default
    try:
        value = int(float(raw))
    except (TypeError, ValueError):
        return default
    return max(minimum, min(maximum, value))


def fallback_url(env):
    raw = ""
    if isinstance(env, dict):
        raw = env.get("CLOUDFLARE_FALLBACK_URL") or env.get("SPORTSDATAVERSE_WORKER_FALLBACK_URL") or ""
    else:
        raw = storage.env_get(env, "CLOUDFLARE_FALLBACK_URL", "") or ""
    raw = str(raw or "").strip().rstrip("/")
    return raw


def _http_json(url, headers=None, timeout=12):
    request = urllib.request.Request(url, headers=headers or {"accept": "application/json"})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        status = int(getattr(response, "status", 200))
        if status < 200 or status >= 300:
            raise RuntimeError(f"HTTP {status} from {url}")
        raw = response.read().decode("utf-8")
    return json.loads(raw)


def _espn_json(url):
    return _http_json(url, headers=service.upstream_headers())


async def fetch_json(url):
    return await asyncio.to_thread(_espn_json, url)


async def fetch_fallback_json(url):
    headers = dict(service.upstream_headers())
    headers["accept"] = "application/json"
    headers["x-sdv-fallback-hop"] = "render-to-cloudflare"
    return await asyncio.to_thread(_http_json, url, headers, 8)


def _header(headers, name):
    if not isinstance(headers, dict):
        return None
    target = name.lower()
    for key, value in headers.items():
        if str(key).lower() == target:
            return value
    return None


def _empty_read(clean_path, payload):
    if not isinstance(payload, dict) or payload.get("error"):
        return True
    if clean_path in READ_PATHS:
        try:
            return int(payload.get("count") or 0) <= 0
        except (TypeError, ValueError):
            return True
    return False


async def handle_request(method, path, query, headers, body, env, fetch_json_impl):
    verb = str(method or "GET").upper()
    clean_path = (path or "/").rstrip("/") or "/"
    route_failed = False
    try:
        status, payload = await service.route(
            verb, path or "/", query or "", headers or {}, body, env, fetch_json_impl
        )
    except Exception as exc:
        print(f"sportsdataverse-render request failed: {exc!r}")
        status, payload, route_failed = 500, {"error": "Internal server error"}, True

    fallback_base = fallback_url(env)
    hop_blocked = bool(_header(headers, "x-sdv-fallback-hop"))
    if (
        verb == "GET"
        and clean_path in READ_PATHS
        and fallback_base
        and not hop_blocked
        and (route_failed or status != 200 or _empty_read(clean_path, payload))
    ):
        target = fallback_base + clean_path + (f"?{query}" if query else "")
        try:
            remote = await fetch_fallback_json(target)
            if isinstance(remote, dict):
                payload = {**remote, "fallback": True, "fallbackSource": fallback_base}
                status = 200
        except Exception as exc:
            print(f"sportsdataverse-render fallback skipped: {exc!r}")

    if clean_path in ("/", "/v1/health") and verb == "GET" and status == 200 and isinstance(payload, dict):
        payload = {
            **payload,
            "primary": "render",
            "storage": storage.storage_kind(env),
            "cloudflareFallbackConfigured": bool(fallback_base),
            "cloudflareFallbackUrl": fallback_base or None,
        }
    return status, payload


class Handler(BaseHTTPRequestHandler):
    server_version = "sportsdataverse-render/1.1.0"

    def log_message(self, fmt, *args):
        return

    def do_OPTIONS(self):
        self._handle("OPTIONS")

    def do_GET(self):
        self._handle("GET")

    def do_POST(self):
        self._handle("POST")

    def _handle(self, method):
        parsed = urlparse(self.path)
        body = None
        if method == "POST":
            try:
                length = int(self.headers.get("content-length") or 0)
            except (TypeError, ValueError):
                length = 0
            if length > MAX_BODY_BYTES:
                self._send_json(413, {"error": "Request body too large"})
                return
            if length > 0:
                raw = self.rfile.read(length)
                try:
                    body = json.loads(raw.decode("utf-8"))
                except Exception:
                    body = None
        headers = {str(key).lower(): value for key, value in self.headers.items()}
        try:
            status, payload = asyncio.run(
                handle_request(
                    method,
                    parsed.path,
                    parsed.query,
                    headers,
                    body,
                    self.server.env,
                    self.server.fetch_json,
                )
            )
        except Exception as exc:
            print(f"sportsdataverse-render handler failed: {exc!r}")
            status, payload = 500, {"error": "Internal server error"}
        self._send_json(status, payload, parsed.path, headers)

    def _send_json(self, status, payload, path="/", request_headers=None):
        clean_path = (path or "/").rstrip("/") or "/"
        headers = {"content-type": "application/json; charset=utf-8"}
        headers.update(service.cors_headers())
        if status == 204 or payload is None:
            self.send_response(status)
            for key, value in headers.items():
                self.send_header(key, value)
            self.send_header("content-length", "0")
            self.end_headers()
            return
        body = json.dumps(payload, separators=(",", ":"))
        if clean_path in SNAPSHOT_PATHS:
            headers["cache-control"] = "public, max-age=30, stale-while-revalidate=120"
            etag = '"' + hashlib.sha256(body.encode("utf-8")).hexdigest()[:32] + '"'
            headers["etag"] = etag
            if _header(request_headers, "if-none-match") == etag:
                self.send_response(304)
                for key, value in headers.items():
                    self.send_header(key, value)
                self.send_header("content-length", "0")
                self.end_headers()
                return
        encoded = body.encode("utf-8")
        self.send_response(status)
        for key, value in headers.items():
            self.send_header(key, value)
        self.send_header("content-length", str(len(encoded)))
        self.end_headers()
        try:
            self.wfile.write(encoded)
        except BrokenPipeError:
            pass


def collection_worker(env):
    enabled = str(env.get("COLLECT_ENABLED", "1")).strip().lower()
    if enabled in ("0", "false", "no", "off"):
        print("sportsdataverse-render collection disabled")
        return
    interval = _int_env("COLLECT_INTERVAL_SECONDS", 300, 15, 3600)
    start_delay = _int_env("COLLECT_START_DELAY_SECONDS", 2, 0, 300)
    if start_delay:
        time.sleep(start_delay)
    while True:
        try:
            summary = asyncio.run(service.collect_all(env, fetch_json))
            print(
                "sportsdataverse-render collect: "
                + f"ok={summary.get('ok')} games={summary.get('gameCount')} "
                + f"leagues={summary.get('leaguesOk')}/{len(summary.get('leaguesSelected') or [])} "
                + f"storage={summary.get('storage')}"
            )
        except Exception as exc:
            print(f"sportsdataverse-render collect failed: {exc!r}")
        time.sleep(interval)


def create_server(port, env, host="0.0.0.0"):
    httpd = ThreadingHTTPServer((host, int(port)), Handler)
    httpd.daemon_threads = True
    httpd.env = env
    httpd.fetch_json = fetch_json
    return httpd


def main():
    sqlite_path = os.environ.get("SQLITE_PATH") or "/tmp/sportsdataverse-render.sqlite"
    db = sqlite_store.SQLiteDB(sqlite_path)
    env = dict(os.environ)
    env["DB"] = db
    if not env.get("SERVICE_NAME"):
        env["SERVICE_NAME"] = "sportsdataverse-render-worker"
    port = int(os.environ.get("PORT") or "8080")
    httpd = create_server(port, env)
    thread = threading.Thread(target=collection_worker, args=(env,), daemon=True, name="sdv-collector")
    thread.start()
    print(
        f"sportsdataverse-render listening on {port} storage=sqlite path={sqlite_path} "
        + f"cloudflareFallback={fallback_url(env) or 'none'}"
    )
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        db.close()


if __name__ == "__main__":
    main()
