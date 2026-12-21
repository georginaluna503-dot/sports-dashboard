import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

import storage


class FakeResult:
    def __init__(self, rows=None):
        self.results = rows or []


class FakeStmt:
    def __init__(self, db, sql):
        self.db = db
        self.sql = " ".join(str(sql).split())
        self.params = ()

    def bind(self, *params):
        self.params = params
        return self

    async def run(self):
        sql = self.sql
        params = self.params
        if sql.startswith("CREATE TABLE") or sql.startswith("CREATE INDEX"):
            return FakeResult()
        if sql.startswith("INSERT INTO sdv_model_snapshots"):
            league, sport, label, captured, count, payload = params
            self.db.snapshots[league] = {
                "league": league,
                "sport": sport,
                "league_label": label,
                "captured_at": captured,
                "game_count": count,
                "payload_json": payload,
            }
            return FakeResult()
        if sql.startswith("INSERT INTO sdv_collector_runs"):
            self.db.run_id += 1
            started, finished, ok_count, failed, count, errors, ok = params
            self.db.runs.append(
                {
                    "id": self.db.run_id,
                    "started_at": started,
                    "finished_at": finished,
                    "leagues_ok": ok_count,
                    "leagues_failed": failed,
                    "game_count": count,
                    "errors": errors,
                    "ok": ok,
                }
            )
            return FakeResult()
        if sql.startswith("INSERT OR REPLACE INTO sdv_odds_tick_batches"):
            captured, count, payload = params
            self.db.ticks[captured] = {
                "captured_at": captured,
                "tick_count": count,
                "payload_json": payload,
            }
            return FakeResult()
        if sql.startswith("DELETE FROM sdv_odds_tick_batches WHERE captured_at <"):
            cutoff = params[0]
            self.db.ticks = {k: v for k, v in self.db.ticks.items() if k >= cutoff}
            return FakeResult()
        if sql.startswith("SELECT COUNT(*) AS count FROM sdv_model_snapshots"):
            return FakeResult([{"count": len(self.db.snapshots)}])
        if sql.startswith("SELECT COUNT(*) AS count FROM sdv_collector_runs"):
            return FakeResult([{"count": len(self.db.runs)}])
        if sql.startswith("DELETE FROM sdv_model_snapshots"):
            self.db.snapshots.clear()
            return FakeResult()
        if sql.startswith("DELETE FROM sdv_collector_runs"):
            self.db.runs.clear()
            return FakeResult()
        if sql.startswith("DELETE FROM sdv_odds_tick_batches"):
            self.db.ticks.clear()
            return FakeResult()
        if "FROM sdv_model_snapshots" in sql:
            return FakeResult([self.db.snapshots[key] for key in sorted(self.db.snapshots)])
        if "FROM sdv_collector_runs" in sql:
            latest = self.db.runs[-1] if self.db.runs else None
            return FakeResult([latest] if latest else [])
        if "FROM sdv_odds_tick_batches" in sql:
            return FakeResult([self.db.ticks[key] for key in sorted(self.db.ticks, reverse=True)])
        raise AssertionError("unexpected SQL: " + sql)


class FakeDB:
    def __init__(self):
        self.snapshots = {}
        self.runs = []
        self.ticks = {}
        self.run_id = 0

    def prepare(self, sql):
        return FakeStmt(self, sql)


def make_snapshot(count=2):
    games = [{"gameId": f"espn:{index}", "market": {}} for index in range(count)]
    return {
        "league": "nba",
        "sport": "basketball",
        "label": "NBA",
        "capturedAt": 1000,
        "gameCount": count,
        "games": games,
    }


class StorageTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        storage.reset_memory()

    def test_env_get_and_kind(self):
        class Env:
            COLLECTOR_TOKEN = "secret"

        self.assertEqual(storage.env_get({"A": 1}, "A"), 1)
        self.assertEqual(storage.env_get(Env(), "COLLECTOR_TOKEN"), "secret")
        self.assertIsNone(storage.env_get(None, "A"))
        self.assertEqual(storage.storage_kind({}), "memory")
        self.assertEqual(storage.storage_kind({"DB": object()}), "d1")

    def test_to_plain_and_rows(self):
        class PyValue:
            def to_py(self):
                return {"a": 1}

        self.assertEqual(storage.to_plain(PyValue()), {"a": 1})
        rows = storage.rows_from_result(FakeResult([{"x": 1}]))
        self.assertEqual(rows, [{"x": 1}])

    async def test_memory_save_and_load(self):
        snapshot = make_snapshot()
        run = {
            "startedAt": 10,
            "finishedAt": 20,
            "leaguesOk": 1,
            "leaguesFailed": 0,
            "gameCount": 2,
            "errors": [],
            "ok": True,
        }
        used = await storage.save_snapshots({}, [snapshot], run)
        self.assertEqual(used, "memory")
        self.assertEqual(await storage.load_snapshots({}), [snapshot])
        self.assertEqual((await storage.load_last_run({}))["gameCount"], 2)

    async def test_d1_save_and_load(self):
        db = FakeDB()
        env = {"DB": db}
        self.assertEqual(await storage.save_snapshots(env, [make_snapshot(2)], {
            "startedAt": 10,
            "finishedAt": 20,
            "leaguesOk": 1,
            "leaguesFailed": 0,
            "gameCount": 2,
            "errors": ["bad league"],
            "ok": False,
        }), "d1")
        loaded = await storage.load_snapshots(env)
        self.assertEqual(len(loaded), 1)
        self.assertEqual(loaded[0]["league"], "nba")
        self.assertEqual(loaded[0]["label"], "NBA")
        self.assertEqual(loaded[0]["capturedAt"], 1000)
        self.assertEqual(loaded[0]["gameCount"], 2)
        self.assertEqual(len(loaded[0]["games"]), 2)
        last = await storage.load_last_run(env)
        self.assertEqual(last["startedAt"], 10)
        self.assertEqual(last["gameCount"], 2)
        self.assertEqual(last["errors"], ["bad league"])
        self.assertFalse(last["ok"])

        await storage.save_snapshots(env, [make_snapshot(3)], {
            "startedAt": 30,
            "finishedAt": 40,
            "leaguesOk": 1,
            "leaguesFailed": 0,
            "gameCount": 3,
            "errors": [],
            "ok": True,
        })
        loaded = await storage.load_snapshots(env)
        self.assertEqual(len(loaded), 1)
        self.assertEqual(loaded[0]["gameCount"], 3)
        last = await storage.load_last_run(env)
        self.assertEqual(last["startedAt"], 30)
        self.assertTrue(last["ok"])

    async def test_d1_empty(self):
        env = {"DB": FakeDB()}
        self.assertEqual(await storage.load_snapshots(env), [])
        self.assertIsNone(await storage.load_last_run(env))
        self.assertEqual(await storage.load_ticks(env), [])

    async def test_ticks_roundtrip_and_clear(self):
        ticks = [
            {"gameId": "espn:1", "league": "nba", "capturedAt": 1000, "market": {"provider": "A"}},
            {"gameId": "espn:2", "league": "nba", "capturedAt": 1000, "market": {"provider": "A"}},
        ]
        env = {"DB": FakeDB()}
        self.assertEqual(await storage.save_odds_ticks(env, ticks), "d1")
        loaded = await storage.load_ticks(env, game_id="espn:1")
        self.assertEqual(len(loaded), 1)
        self.assertEqual(loaded[0]["gameId"], "espn:1")
        self.assertEqual(len(await storage.load_ticks(env, league="nba")), 2)
        await storage.save_odds_ticks(env, [
            {"gameId": "espn:1", "league": "nba", "capturedAt": 2000, "market": {"provider": "B"}}
        ])
        self.assertEqual(len(await storage.load_ticks(env, game_id="espn:1")), 2)
        await storage.clear_all(env)
        self.assertEqual(await storage.load_ticks(env), [])
        self.assertEqual(env["DB"].ticks, {})

    async def test_clear_all_memory_and_d1(self):
        run = {
            "startedAt": 10,
            "finishedAt": 20,
            "leaguesOk": 1,
            "leaguesFailed": 0,
            "gameCount": 2,
            "errors": [],
            "ok": True,
        }
        await storage.save_snapshots({}, [make_snapshot(2)], run)
        cleared = await storage.clear_all({})
        self.assertEqual(cleared, {"snapshots": 1, "runs": 1})
        self.assertEqual(await storage.load_snapshots({}), [])
        self.assertIsNone(await storage.load_last_run({}))
        self.assertEqual(await storage.clear_all({}), {"snapshots": 0, "runs": 0})

        env = {"DB": FakeDB()}
        await storage.save_snapshots(env, [make_snapshot(2)], run)
        cleared = await storage.clear_all(env)
        self.assertEqual(cleared, {"snapshots": 1, "runs": 1})
        self.assertEqual(await storage.load_snapshots(env), [])
        self.assertIsNone(await storage.load_last_run(env))


if __name__ == "__main__":
    unittest.main()
