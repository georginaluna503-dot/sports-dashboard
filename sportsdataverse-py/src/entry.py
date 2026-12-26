"""Cloudflare Python Worker entrypoint for sportsdataverse-py."""

import gzip
import hashlib
import json
from urllib.parse import urlparse

from workers import Response, WorkerEntrypoint, fetch

import service


async def fetch_json(url):
    response = await fetch(url, headers=service.upstream_headers())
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
            status, payload = 500, {"error": "Internal server error"}
        headers = {"content-type": "application/json; charset=utf-8"}
        headers.update(service.cors_headers())
        is_snapshot = url.path.rstrip("/") in ("/snapshot.json", "/v1/snapshot.json", "/api/snapshot")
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
