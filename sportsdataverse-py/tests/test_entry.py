import contextlib
import io
import json
import sys
import types
import unittest
from pathlib import Path

SRC = Path(__file__).resolve().parents[1] / "src"
sys.path.insert(0, str(SRC))

fake_workers = types.ModuleType("workers")


class FakeResponse:
    def __init__(self, body="", status=200, headers=None):
        self.body = body
        self.status = status
        self.headers = headers or {}

    @classmethod
    def json(cls, data, status=200, headers=None):
        return cls(json.dumps(data), status=status, headers=headers)


class FakeWorkerEntrypoint:
    env = None


async def fake_fetch(*args, **kwargs):
    raise RuntimeError("fake fetch was not replaced")


fake_workers.Response = FakeResponse
fake_workers.WorkerEntrypoint = FakeWorkerEntrypoint
fake_workers.fetch = fake_fetch
sys.modules.setdefault("workers", fake_workers)

import entry  # noqa: E402
import storage  # noqa: E402


class FakeRequest:
    def __init__(self, url, method="GET", headers=None, body=None):
        self.url = url
        self.method = method
        self.headers = headers or {}
        self.body = body

    async def json(self):
        return self.body


def nba_payload():
    return {
        "events": [
            {
                "id": "77",
                "date": "2026-12-21T19:30Z",
                "shortName": "NYK @ BOS",
                "competitions": [
                    {
                        "competitors": [
                            {
                                "homeAway": "home",
                                "team": {"id": "2", "displayName": "Boston Celtics", "abbreviation": "BOS"},
                            },
                            {
                                "homeAway": "away",
                                "team": {"id": "18", "displayName": "New York Knicks", "abbreviation": "NYK"},
                            },
                        ],
                        "odds": [
                            {
                                "provider": {"name": "ESPN BET"},
                                "moneyline": {
                                    "home": {"close": {"odds": "-150"}},
                                    "away": {"close": {"odds": "+130"}},
                                },
                            }
                        ],
                    }
                ],
            }
        ]
    }


class EntryTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        storage.reset_memory()
        self.worker = entry.Default()
        self.worker.env = {
            "COLLECTOR_TOKEN": "secret",
            "ESPN_LEAGUES": "basketball/nba",
            "ESPN_SITE_BASE_URL": "https://mock.espn.test",
        }

    async def test_fetch_health_and_cors(self):
        response = await self.worker.fetch(
            FakeRequest("https://sportsdataverse-py.example.workers.dev/v1/health")
        )
        self.assertEqual(response.status, 200)
        self.assertIn("application/json", response.headers["content-type"])
        self.assertEqual(response.headers["access-control-allow-origin"], "*")
        payload = json.loads(response.body)
        self.assertEqual(payload["service"], "sportsdataverse-py")
        self.assertEqual(payload["sources"]["espn"]["siteBaseUrls"], ["https://mock.espn.test"])

    async def test_fetch_snapshot_is_compact_and_cacheable(self):
        response = await self.worker.fetch(
            FakeRequest("https://sportsdataverse-py.example.workers.dev/snapshot.json")
        )
        self.assertEqual(response.status, 200)
        self.assertIn("public, max-age=30", response.headers["cache-control"])
        self.assertEqual(response.headers["access-control-allow-origin"], "*")
        self.assertNotIn(": ", response.body, "compact snapshot JSON should not use spaces")
        payload = json.loads(response.body)
        self.assertEqual(payload["schema"], "sportsdataverse-snapshot-v1")
        self.assertEqual(payload["count"], 0)
        etag = response.headers["etag"]
        self.assertTrue(etag.startswith('"') and etag.endswith('"'))
        cached = await self.worker.fetch(
            FakeRequest(
                "https://sportsdataverse-py.example.workers.dev/api/snapshot",
                headers={"if-none-match": etag},
            )
        )
        self.assertEqual(cached.status, 304)
        self.assertEqual(cached.headers["etag"], etag)
        self.assertEqual(json.loads(response.body), json.loads(json.dumps(payload)))

    async def test_fetch_post_edge_and_options(self):
        response = await self.worker.fetch(
            FakeRequest(
                "https://example.workers.dev/v1/edge",
                method="POST",
                headers={"content-type": "application/json"},
                body={"modelProbability": 0.55, "americanOdds": -110, "oppositeOdds": -110},
            )
        )
        self.assertEqual(response.status, 200)
        payload = json.loads(response.body)
        self.assertAlmostEqual(payload["edgePct"], 5.0, places=4)

        bad = await self.worker.fetch(
            FakeRequest("https://example.workers.dev/v1/edge", method="POST", body=None)
        )
        self.assertEqual(bad.status, 400)

        options = await self.worker.fetch(
            FakeRequest("https://example.workers.dev/v1/edge", method="OPTIONS")
        )
        self.assertEqual(options.status, 204)
        self.assertEqual(options.body, "")
        self.assertEqual(options.headers["access-control-allow-methods"], "GET, POST, OPTIONS")

    async def test_fetch_storage_error_returns_json_500(self):
        class BrokenDB:
            def prepare(self, sql):
                raise RuntimeError("D1 unavailable")

        self.worker.env["DB"] = BrokenDB()
        with contextlib.redirect_stdout(io.StringIO()):
            response = await self.worker.fetch(
                FakeRequest("https://example.workers.dev/v1/modeling-data")
            )
        self.assertEqual(response.status, 500)
        self.assertIn("application/json", response.headers["content-type"])
        self.assertEqual(json.loads(response.body), {"error": "Internal server error"})

    async def test_d1_error_proxies_to_render_fallback(self):
        class BrokenDB:
            def prepare(self, sql):
                raise RuntimeError("D1 unavailable")

        self.worker.env["DB"] = BrokenDB()
        self.worker.env["RENDER_FALLBACK_URL"] = "https://render.example"
        original = entry.fetch
        calls = []

        class FetchResponse:
            status = 200

            async def text(self):
                return json.dumps({"schema": "sportsdataverse-snapshot-v1", "count": 1, "games": [{"gameId": "espn:1"}]})

        async def fake_fetch(url, headers=None):
            calls.append((url, headers or {}))
            return FetchResponse()

        entry.fetch = fake_fetch
        try:
            with contextlib.redirect_stdout(io.StringIO()):
                response = await self.worker.fetch(
                    FakeRequest("https://example.workers.dev/api/snapshot")
                )
        finally:
            entry.fetch = original
        self.assertEqual(response.status, 200)
        payload = json.loads(response.body)
        self.assertTrue(payload["fallback"])
        self.assertEqual(payload["fallbackSource"], "https://render.example")
        self.assertEqual(calls[0][0], "https://render.example/api/snapshot")
        self.assertEqual(calls[0][1].get("x-sdv-fallback-hop"), "cloudflare-to-render")

    async def test_fetch_json_wrapper(self):
        class FetchResponse:
            def __init__(self, status, text):
                self.status = status
                self._text = text

            async def text(self):
                return self._text

        original = entry.fetch

        async def fake_ok(url, headers=None):
            self.assertEqual(url, "https://mock.espn.test/scoreboard")
            self.assertIn("user-agent", headers)
            return FetchResponse(200, json.dumps({"events": []}))

        entry.fetch = fake_ok
        try:
            self.assertEqual(await entry.fetch_json("https://mock.espn.test/scoreboard"), {"events": []})
        finally:
            entry.fetch = original

        async def fake_403(url, headers=None):
            return FetchResponse(403, "<html>blocked</html>")

        entry.fetch = fake_403
        try:
            with self.assertRaises(RuntimeError) as ctx:
                await entry.fetch_json("https://mock.espn.test/scoreboard")
            self.assertIn("HTTP 403", str(ctx.exception))
        finally:
            entry.fetch = original

        async def fake_html(url, headers=None):
            return FetchResponse(200, "<html>challenge</html>")

        entry.fetch = fake_html
        try:
            with self.assertRaises(RuntimeError) as ctx:
                await entry.fetch_json("https://mock.espn.test/scoreboard")
            self.assertIn("Invalid JSON", str(ctx.exception))
        finally:
            entry.fetch = original

    async def test_scheduled_collects_into_memory(self):
        original = entry.fetch
        calls = []

        class FetchResponse:
            status = 200

            async def text(self):
                return json.dumps(nba_payload())

        async def fake_fetch_live(url, headers=None):
            calls.append(url)
            return FetchResponse()

        entry.fetch = fake_fetch_live
        try:
            with contextlib.redirect_stdout(io.StringIO()):
                # Pass an empty env to verify the handler uses self.env bindings.
                await self.worker.scheduled(None, {}, None)
        finally:
            entry.fetch = original
        self.assertEqual(
            calls,
            ["https://mock.espn.test/apis/site/v2/sports/basketball/nba/scoreboard?limit=100"],
        )
        snapshots = storage.memory_store()["snapshots"]
        self.assertIn("nba", snapshots)
        self.assertEqual(snapshots["nba"]["gameCount"], 1)
        self.assertEqual(snapshots["nba"]["games"][0]["gameId"], "espn:77")


if __name__ == "__main__":
    unittest.main()
