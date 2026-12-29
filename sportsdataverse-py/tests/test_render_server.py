import asyncio
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "src"))

import render_server  # noqa: E402
import service  # noqa: E402
import sqlite_store  # noqa: E402
import storage  # noqa: E402


def make_snapshot(count=2):
    games = []
    for index in range(count):
        games.append(
            {
                "gameId": f"espn:{index}",
                "sport": "basketball",
                "league": "nba",
                "leagueLabel": "NBA",
                "name": f"A{index} @ H{index}",
                "startMs": 1000 + index,
                "status": "pre",
                "completed": False,
                "homeTeam": {"name": "Home"},
                "awayTeam": {"name": "Away"},
                "capturedAt": 1000,
                "market": {"provider": "ESPN BET", "moneyline": {"home": -150, "away": 130}},
            }
        )
    return {
        "league": "nba",
        "sport": "basketball",
        "label": "NBA",
        "capturedAt": 1000,
        "gameCount": count,
        "games": games,
    }


class RenderServerTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        storage.reset_memory()
        storage.reset_schema_cache()
        service.invalidate_snapshot_cache()
        self.tempdir = tempfile.TemporaryDirectory()
        self.db = sqlite_store.SQLiteDB(str(Path(self.tempdir.name) / "sdv.sqlite"))
        self.env = {
            "DB": self.db,
            "SERVICE_NAME": "sportsdataverse-render-worker",
            "ESPN_LEAGUES": "basketball/nba",
            "CLOUDFLARE_FALLBACK_URL": "https://cloudflare.example",
        }

    def tearDown(self):
        self.db.close()
        self.tempdir.cleanup()

    async def test_sqlite_store_roundtrip_and_health(self):
        run = {
            "startedAt": 10,
            "finishedAt": 20,
            "leaguesOk": 1,
            "leaguesFailed": 0,
            "gameCount": 2,
            "errors": [],
            "ok": True,
        }
        used = await storage.save_snapshots(self.env, [make_snapshot(2)], run)
        self.assertEqual(used, "sqlite")
        status, payload = await render_server.handle_request(
            "GET", "/v1/health", "", {}, None, self.env, render_server.fetch_json
        )
        self.assertEqual(status, 200)
        self.assertEqual(payload["service"], "sportsdataverse-render-worker")
        self.assertEqual(payload["storage"], "sqlite")
        self.assertEqual(payload["primary"], "render")
        self.assertTrue(payload["cloudflareFallbackConfigured"])
        self.assertEqual(payload["lastRun"]["gameCount"], 2)

    async def test_empty_read_uses_cloudflare_fallback_unless_hop_header(self):
        original = render_server.fetch_fallback_json
        calls = []

        async def fake_fallback(url):
            calls.append(url)
            return {
                "schema": "sportsdataverse-snapshot-v1",
                "count": 1,
                "generatedAt": 2000,
                "games": [{"gameId": "espn:9", "homeTeam": {"name": "H"}, "awayTeam": {"name": "A"}}],
            }

        render_server.fetch_fallback_json = fake_fallback
        try:
            status, payload = await render_server.handle_request(
                "GET", "/api/snapshot", "limit=5", {}, None, self.env, render_server.fetch_json
            )
            self.assertEqual(status, 200)
            self.assertTrue(payload["fallback"])
            self.assertEqual(payload["fallbackSource"], "https://cloudflare.example")
            self.assertEqual(payload["count"], 1)
            self.assertEqual(calls, ["https://cloudflare.example/api/snapshot?limit=5"])

            calls.clear()
            status, payload = await render_server.handle_request(
                "GET",
                "/api/snapshot",
                "",
                {"x-sdv-fallback-hop": "cloudflare-to-render"},
                None,
                self.env,
                render_server.fetch_json,
            )
            self.assertEqual(status, 200)
            self.assertNotIn("fallback", payload)
            self.assertEqual(calls, [])
        finally:
            render_server.fetch_fallback_json = original

    async def test_local_snapshot_does_not_call_fallback(self):
        run = {
            "startedAt": 10,
            "finishedAt": 20,
            "leaguesOk": 1,
            "leaguesFailed": 0,
            "gameCount": 2,
            "errors": [],
            "ok": True,
        }
        await storage.save_snapshots(self.env, [make_snapshot(2)], run)
        original = render_server.fetch_fallback_json

        async def fail_fallback(url):
            raise AssertionError("fallback must not be called")

        render_server.fetch_fallback_json = fail_fallback
        try:
            status, payload = await render_server.handle_request(
                "GET", "/api/snapshot", "", {}, None, self.env, render_server.fetch_json
            )
            self.assertEqual(status, 200)
            self.assertEqual(payload["count"], 2)
            self.assertNotIn("fallback", payload)
        finally:
            render_server.fetch_fallback_json = original

    async def test_collection_writes_sqlite(self):
        async def noop_fetch(url):
            return {"events": []}
        summary = await service.collect_all(self.env, noop_fetch, now_ms=1700000000000)
        self.assertEqual(summary["leaguesSelected"], ["basketball/nba"])
        self.assertEqual(summary["storage"], "sqlite")
        status, health = await render_server.handle_request(
            "GET", "/v1/health", "", {}, None, self.env, render_server.fetch_json
        )
        self.assertEqual(status, 200)
        self.assertEqual(health["storage"], "sqlite")


if __name__ == "__main__":
    unittest.main()
