import asyncio
import json
import sys
import tempfile
import threading
import unittest
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))
sys.path.insert(0, str(ROOT))

import fallback_server  # noqa: E402
import service  # noqa: E402
import sqlite_store  # noqa: E402
import storage  # noqa: E402


def make_snapshot(count=2, captured_at=1000):
    games = [
        {
            "gameId": f"espn:{index}",
            "market": {},
            "capturedAt": captured_at,
        }
        for index in range(count)
    ]
    return {
        "league": "nba",
        "sport": "basketball",
        "label": "NBA",
        "capturedAt": captured_at,
        "gameCount": count,
        "games": games,
    }


class BrokenDB:
    def prepare(self, sql):
        raise RuntimeError("primary D1 unavailable")


class SqliteFallbackTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        storage.reset_memory()
        storage.reset_schema_cache()
        self.tempdir = tempfile.TemporaryDirectory()
        self.path = str(Path(self.tempdir.name) / "fallback.sqlite")
        self.db = sqlite_store.SqliteDB(self.path)

    def tearDown(self):
        try:
            self.db.close()
        except Exception:
            pass
        self.tempdir.cleanup()

    async def test_sqlite_store_roundtrip_and_unchanged_snapshot_skip(self):
        env = {"DB": self.db, "COLLECTOR_TOKEN": "secret"}
        self.assertEqual(await storage.save_snapshots(env, [make_snapshot(2)], {
            "startedAt": 10,
            "finishedAt": 20,
            "leaguesOk": 1,
            "leaguesFailed": 0,
            "gameCount": 2,
            "errors": [],
            "ok": True,
        }), "d1")
        loaded = await storage.load_snapshots(env, leagues=["nba"])
        self.assertEqual(len(loaded), 1)
        self.assertEqual(loaded[0]["capturedAt"], 1000)
        self.assertEqual(len(loaded[0]["games"]), 2)

        # Same games and market with a newer capturedAt must not rewrite the snapshot row.
        self.assertEqual(await storage.save_snapshots(env, [make_snapshot(2, 2000)], {
            "startedAt": 30,
            "finishedAt": 40,
            "leaguesOk": 1,
            "leaguesFailed": 0,
            "gameCount": 2,
            "errors": [],
            "ok": True,
        }, existing=loaded), "d1")
        loaded_again = await storage.load_snapshots(env, leagues=["nba"])
        self.assertEqual(loaded_again[0]["capturedAt"], 1000)
        self.assertEqual(len(await storage.load_snapshots(env, leagues=["nfl"])), 0)
        self.assertEqual((await storage.load_last_run(env))["startedAt"], 30)

        status, health = await service.route(
            "GET", "/v1/health", "", {}, None, env, None, now_ms=5000
        )
        self.assertEqual(status, 200)
        self.assertEqual(health["storage"], "sqlite")
        self.assertEqual(health["snapshot"]["path"], "/snapshot.json")
        self.assertFalse(health["fallbackConfigured"])

        tick = {"gameId": "espn:0", "league": "nba", "capturedAt": 1000, "market": {"provider": "A"}}
        self.assertEqual(await storage.save_odds_ticks(env, [tick]), "d1")
        self.assertEqual(len(await storage.load_ticks(env, game_id="espn:0")), 1)
        status, snap = await service.route(
            "GET", "/snapshot.json", "", {}, None, env, None, now_ms=5000
        )
        self.assertEqual(status, 200)
        self.assertEqual(snap["schema"], "sportsdataverse-snapshot-v1")
        self.assertEqual(snap["count"], 2)
        self.assertEqual(snap["tickCount"], 1)
        cleared = await storage.clear_all(env)
        self.assertEqual(cleared, {"snapshots": 1, "runs": 2})
        self.assertEqual(await storage.load_ticks(env), [])

    async def test_primary_failure_uses_fallback_database(self):
        env = {"DB": BrokenDB(), "DB_FALLBACK": self.db, "COLLECTOR_TOKEN": "secret"}
        used = await storage.save_snapshots(env, [make_snapshot(2)], {
            "startedAt": 10,
            "finishedAt": 20,
            "leaguesOk": 1,
            "leaguesFailed": 0,
            "gameCount": 2,
            "errors": [],
            "ok": True,
        })
        self.assertEqual(used, "d1-fallback")
        loaded = await storage.load_snapshots(env)
        self.assertEqual(len(loaded), 1)
        self.assertEqual((await storage.load_last_run(env))["startedAt"], 10)
        status, health = await service.route(
            "GET", "/v1/health", "", {}, None, env, None, now_ms=5000
        )
        self.assertEqual(status, 200)
        self.assertTrue(health["fallbackConfigured"])
        self.assertNotIn("storageError", health)
        cleared = await storage.clear_all(env)
        self.assertEqual(cleared, {"snapshots": 1, "runs": 1})

    async def test_fly_server_routes_http_requests(self):
        env = {"COLLECTOR_TOKEN": "secret", "ESPN_LEAGUES": "basketball/nba"}
        server = fallback_server.create_server("127.0.0.1", 0, self.db, env)
        port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            def get(path):
                with urllib.request.urlopen(f"http://127.0.0.1:{port}{path}", timeout=5) as response:
                    return response.status, json.loads(response.read().decode("utf-8"))

            status, health = await asyncio.to_thread(get, "/v1/health")
            self.assertEqual(status, 200)
            self.assertEqual(health["service"], "sportsdataverse-py")
            self.assertEqual(health["storage"], "sqlite")

            status, modeling = await asyncio.to_thread(get, "/v1/modeling-data?league=nba")
            self.assertEqual(status, 200)
            self.assertEqual(modeling["count"], 0)

            status, snap = await asyncio.to_thread(get, "/snapshot.json")
            self.assertEqual(status, 200)
            self.assertEqual(snap["schema"], "sportsdataverse-snapshot-v1")
            self.assertEqual(snap["games"], [])

            def post(path, body, token=None):
                headers = {"content-type": "application/json"}
                if token:
                    headers["x-collector-token"] = token
                request = urllib.request.Request(
                    f"http://127.0.0.1:{port}{path}",
                    data=json.dumps(body).encode("utf-8"),
                    headers=headers,
                    method="POST",
                )
                try:
                    with urllib.request.urlopen(request, timeout=5) as response:
                        return response.status, json.loads(response.read().decode("utf-8"))
                except urllib.error.HTTPError as exc:
                    return exc.code, json.loads(exc.read().decode("utf-8"))

            status, denied = await asyncio.to_thread(post, "/v1/clear", {}, None)
            self.assertEqual(status, 401)
            self.assertEqual(denied["error"], "Unauthorized")
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=5)

    def test_fallback_worker_config_is_a_second_worker(self):
        self.assertTrue((ROOT / "wrangler.fallback.jsonc").exists())
        self.assertTrue((ROOT / "fly.toml").exists())
        self.assertTrue((ROOT / "Dockerfile").exists())
        config = (ROOT / "wrangler.fallback.jsonc").read_text()
        self.assertIn("sportsdataverse-py-fallback", config)
        self.assertIn("sportsdataverse_py_fallback", config)


if __name__ == "__main__":
    unittest.main()
