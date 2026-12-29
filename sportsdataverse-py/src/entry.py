"""Cloudflare Python Worker entrypoint for sportsdataverse-py."""

import gzip
import hashlib
import json
from urllib.parse import urlparse

from workers import Response, WorkerEntrypoint, fetch

import service


READ_PATHS = ("/snapshot.json", "/v1/snapshot.json", "/api/snapshot", "/v1/modeling-data", "/v1/enrichment", "/v1/ticks")


def _empty_read(clean_path, payload):
    if not isinstance(payload, dict) or payload.get("error"):
        return True
    if clean_path in READ_PATHS:
        try:
            return int(payload.get("count") or 0) <= 0
        except (TypeError, ValueError):
            return True
    return False


async def fetch_json(url, extra_headers=None):
    headers = service.upstream_headers()
    if extra_headers:
        headers.update(extra_headers)
    response = await fetch(url, headers=headers)
    status = int(response.status)
    text = await response.text()
    if status < 200 or status >= 300:
        raise RuntimeError(f"HTTP {status} from {url}")
    try:
        return json.loads(text)
    except Exception as exc:
        raise RuntimeError(f"Invalid JSON from {url}: {exc}")


class Default(WorkerEntrypoint):
    async def fetch(self, request):
        url = urlparse(request.url)
        method = str(request.method or "GET").upper()
        body = None
        if method == "POST":
            try:
                body = await request.json()
            except Exception:
                body = None
        clean_path = (url.path or "/").rstrip("/") or "/"
        route_failed = False
        try:
            status, payload = await service.route(
                method,
                url.path,
                url.query,
                request.headers,
                body,
                self.env,
                fetch_json,
            )
        except Exception as exc:
            print(f"sportsdataverse-py request failed: {exc!r}")
            status, payload, route_failed = 500, {"error": "Internal server error"}, True
        fallback_base = str(service.env_get(self.env, "NEON_FALLBACK_URL") or service.env_get(self.env, "RENDER_FALLBACK_URL") or "").strip().rstrip("/")
        hop_header = None
        try:
            hop_header = request.headers.get("x-sdv-fallback-hop")
        except Exception:
            hop_header = None
        if (
            method == "GET"
            and clean_path in READ_PATHS
            and fallback_base
            and not hop_header
            and (route_failed or status != 200 or _empty_read(clean_path, payload))
        ):
            target = fallback_base + clean_path + (f"?{url.query}" if url.query else "")
            try:
                remote = await fetch_json(
                    target, extra_headers={"x-sdv-fallback-hop": "cloudflare-to-neon"}
                )
                if isinstance(remote, dict):
                    payload = {**remote, "fallback": True, "fallbackSource": fallback_base}
                    status = 200
            except Exception as exc:
                print(f"sportsdataverse-py render fallback skipped: {exc!r}")
        if clean_path in ("/", "/v1/health") and method == "GET" and status == 200 and isinstance(payload, dict):
            payload = {
                **payload,
                "neonFallbackConfigured": bool(fallback_base),
                "neonFallbackUrl": fallback_base or None,
                "renderFallbackConfigured": bool(fallback_base),
                "renderFallbackUrl": fallback_base or None,
            }
        headers = {"content-type": "application/json; charset=utf-8"}
        headers.update(service.cors_headers())
        is_snapshot = clean_path in ("/snapshot.json", "/v1/snapshot.json", "/api/snapshot")
        body = "" if payload is None else json.dumps(payload, separators=(",", ":"))
        if is_snapshot:
            headers["cache-control"] = "public, max-age=30, stale-while-revalidate=120"
            if body:
                etag = '"' + hashlib.sha256(body.encode("utf-8")).hexdigest()[:32] + '"'
                headers["etag"] = etag
                if str(request.headers.get("if-none-match") or "") == etag:
                    return Response("", status=304, headers=headers)
        if payload is None:
            return Response("", status=status, headers=headers)
        accept = str(request.headers.get("accept-encoding") or "").lower()
        if is_snapshot and "gzip" in accept and len(body) >= 512:
            headers["content-encoding"] = "gzip"
            headers["vary"] = "Accept-Encoding"
            return Response(gzip.compress(body.encode("utf-8"), compresslevel=6), status=status, headers=headers)
        return Response(body, status=status, headers=headers)

    async def scheduled(self, controller, env, ctx):
        # The runtime can pass an empty env here; the entrypoint binding on
        # self.env carries the D1 binding and vars for scheduled events.
        target_env = self.env if self.env is not None else env
        try:
            summary = await service.collect_all(target_env, fetch_json)
            text = json.dumps(summary)
            print("sportsdataverse-py scheduled collect: " + text[:1500])
        except Exception as exc:
            print(f"sportsdataverse-py scheduled collect failed: {exc!r}")
