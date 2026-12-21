import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

import odds
import service
import storage


def espn_event(event_id, date, home, away, odds_list, state="pre"):
    return {
        "id": event_id,
        "date": date,
        "shortName": f"{away['abbr']} @ {home['abbr']}",
        "status": {"type": {"state": state, "completed": state == "post", "shortDetail": state}},
        "competitions": [
            {
                "competitors": [
                    {
                        "homeAway": "home",
                        "score": "0",
                        "team": {
                            "id": "1",
                            "displayName": home["name"],
                            "abbreviation": home["abbr"],
                        },
                    },
                    {
                        "homeAway": "away",
                        "score": "0",
                        "team": {
                            "id": "2",
                            "displayName": away["name"],
                            "abbreviation": away["abbr"],
                        },
                    },
                ],
                "odds": odds_list,
            }
        ],
    }


def nba_payload():
    return {
        "events": [
            espn_event(
                "1",
                "2026-12-21T19:30Z",
                {"name": "Boston Celtics", "abbr": "BOS"},
                {"name": "New York Knicks", "abbr": "NYK"},
                [
                    {
                        "provider": {"name": "ESPN BET"},
                        "details": "BOS -3.5",
                        "moneyline": {
                            "home": {"close": {"odds": "-150"}},
                            "away": {"close": {"odds": "+130"}},
                        },
                        "pointSpread": {
                            "home": {"close": {"line": "-3.5", "odds": "-110"}},
                            "away": {"close": {"line": "+3.5", "odds": "-110"}},
                        },
                        "total": {
                            "over": {"close": {"line": "o220.5", "odds": "-110"}},
                            "under": {"close": {"line": "u220.5", "odds": "-110"}},
                        },
                    }
                ],
            )
        ]
    }


def epl_payload():
    return {
        "events": [
            espn_event(
                "2",
                "2026-12-21T20:00Z",
                {"name": "Home FC", "abbr": "HOM"},
                {"name": "Away FC", "abbr": "AWY"},
                [
                    {
                        "provider": {"name": "ESPN BET"},
                        "details": "Home -1.5",
                        "moneyline": {
                            "home": {"close": {"odds": "-120"}},
                            "away": {"close": {"odds": "+300"}},
                            "draw": {"close": {"odds": "+250"}},
                        },
                    }
                ],
                state="post",
            )
        ]
    }


async def fake_fetch(url):
    if "basketball/nba" in url:
        return nba_payload()
    if "soccer/eng.1" in url:
        return epl_payload()
    raise RuntimeError("unexpected url " + url)


class ServiceTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        storage.reset_memory()
        self.env = {
            "COLLECTOR_TOKEN": "secret",
            "ESPN_LEAGUES": "basketball/nba,soccer/eng.1",
            "ESPN_MAX_LEAGUES_PER_RUN": "5",
            "ESPN_SITE_BASE_URL": "https://mock.espn.test",
        }

    async def collect(self):
        return await service.route(
            "POST", "/v1/collect", "", {"x-collector-token": "secret"}, None, self.env, fake_fetch, now_ms=5000
        )

    async def test_health_initial(self):
        status, payload = await service.route(
            "GET", "/v1/health", "", {}, None, self.env, fake_fetch, now_ms=1000
        )
        self.assertEqual(status, 200)
        self.assertTrue(payload["ok"])
        self.assertEqual(payload["service"], "sportsdataverse-py")
        self.assertEqual(payload["storage"], "memory")
        self.assertTrue(payload["collectorTokenConfigured"])
        self.assertEqual(payload["snapshots"], [])
        self.assertIsNone(payload["lastRun"])
        self.assertEqual(
            payload["sources"]["espn"]["leagues"],
            ["basketball/nba", "soccer/eng.1"],
        )
        self.assertEqual(payload["sources"]["espn"]["maxLeaguesPerRun"], 5)
        self.assertEqual(payload["sources"]["espn"]["siteBaseUrls"], ["https://mock.espn.test"])

        root_status, root_payload = await service.route(
            "GET", "/", "", {}, None, self.env, fake_fetch, now_ms=1000
        )
        self.assertEqual(root_status, 200)
        self.assertEqual(root_payload["service"], "sportsdataverse-py")

    async def test_collect_token_checks(self):
        env_no_token = dict(self.env)
        env_no_token.pop("COLLECTOR_TOKEN")
        status, payload = await service.route(
            "POST", "/v1/collect", "", {}, None, env_no_token, fake_fetch
        )
        self.assertEqual(status, 503)
        self.assertIn("COLLECTOR_TOKEN", payload["error"])

        status, payload = await service.route(
            "POST", "/v1/collect", "", {"x-collector-token": "wrong"}, None, self.env, fake_fetch
        )
        self.assertEqual(status, 401)

        status, payload = await service.route(
            "POST", "/v1/collect", "", {}, None, self.env, fake_fetch
        )
        self.assertEqual(status, 401)

        status, payload = await service.route(
            "POST", "/v1/collect", "", {"x-collector-token": "s\u00e9cret"}, None, self.env, fake_fetch
        )
        self.assertEqual(status, 401)

    async def test_clear_requires_token_and_clears_storage(self):
        await self.collect()
        env_no_token = dict(self.env)
        env_no_token.pop("COLLECTOR_TOKEN")
        status, payload = await service.route(
            "POST", "/v1/clear", "", {"x-collector-token": "secret"}, None, env_no_token, fake_fetch
        )
        self.assertEqual(status, 503)
        self.assertIn("COLLECTOR_TOKEN", payload["error"])

        status, payload = await service.route(
            "POST", "/v1/clear", "", {"x-collector-token": "wrong"}, None, self.env, fake_fetch
        )
        self.assertEqual(status, 401)

        status, payload = await service.route(
            "POST", "/v1/clear", "", {}, None, self.env, fake_fetch
        )
        self.assertEqual(status, 401)
        self.assertEqual(len(storage.memory_store()["snapshots"]), 2)

        status, payload = await service.route(
            "POST", "/v1/clear", "", {"x-collector-token": "secret"}, None, self.env, fake_fetch
        )
        self.assertEqual(status, 200)
        self.assertEqual(payload, {"ok": True, "cleared": True, "snapshots": 2, "runs": 1})

        status, health = await service.route(
            "GET", "/v1/health", "", {}, None, self.env, fake_fetch, now_ms=9000
        )
        self.assertEqual(status, 200)
        self.assertEqual(health["snapshots"], [])
        self.assertIsNone(health["lastRun"])

        status, payload = await service.route(
            "POST", "/v1/clear", "", {"x-collector-token": "secret"}, None, self.env, fake_fetch
        )
        self.assertEqual(status, 200)
        self.assertEqual(payload["snapshots"], 0)
        self.assertEqual(payload["runs"], 0)

    async def test_collect_freezes_pregame_close_after_game_starts(self):
        await self.collect()

        async def post_fetch(url):
            if "basketball/nba" in url:
                return {"events": [espn_event("1", "2026-12-21T19:30Z", {"name": "Boston Celtics", "abbr": "BOS"}, {"name": "New York Knicks", "abbr": "NYK"}, [], state="post")]}
            if "soccer/eng.1" in url:
                return {"events": [espn_event("2", "2026-12-21T20:00Z", {"name": "Home FC", "abbr": "HOM"}, {"name": "Away FC", "abbr": "AWY"}, [], state="post")]}
            raise RuntimeError("unexpected url " + url)

        status, summary = await service.route(
            "POST", "/v1/collect", "", {"x-collector-token": "secret"}, None, self.env, post_fetch, now_ms=6000
        )
        self.assertEqual(status, 200)
        self.assertEqual(summary["gamesWithOdds"], 2)

        status, payload = await service.route(
            "GET", "/v1/modeling-data", "?league=nba", {}, None, self.env, post_fetch, now_ms=7000
        )
        self.assertEqual(status, 200)
        game = payload["games"][0]
        self.assertEqual(game["status"], "post")
        self.assertTrue(game["completed"])
        self.assertTrue(game["marketFrozen"])
        self.assertEqual(game["market"]["moneyline"]["home"], -150)
        self.assertEqual(game["marketCapturedAt"], 5000)

    async def test_changed_ticks_and_compact_snapshot(self):
        status, summary = await self.collect()
        self.assertEqual(status, 200)
        self.assertEqual(summary["ticksAppended"], 2)

        status, again = await service.route(
            "POST", "/v1/collect", "", {"x-collector-token": "secret"}, None, self.env, fake_fetch, now_ms=6000
        )
        self.assertEqual(status, 200)
        self.assertEqual(again["ticksAppended"], 0, "unchanged market must not append a tick")

        async def moved_fetch(url):
            if "basketball/nba" in url:
                payload = nba_payload()
                odds_entry = payload["events"][0]["competitions"][0]["odds"][0]
                odds_entry["moneyline"]["home"]["close"]["odds"] = "-165"
                return payload
            if "soccer/eng.1" in url:
                return epl_payload()
            raise RuntimeError("unexpected url " + url)

        status, moved = await service.route(
            "POST", "/v1/collect", "", {"x-collector-token": "secret"}, None, self.env, moved_fetch, now_ms=7000
        )
        self.assertEqual(status, 200)
        self.assertEqual(moved["ticksAppended"], 1)

        status, snap = await service.route(
            "GET", "/snapshot.json", "", {}, None, self.env, fake_fetch, now_ms=8000
        )
        self.assertEqual(status, 200)
        self.assertEqual(snap["schema"], "sportsdataverse-snapshot-v1")
        self.assertEqual(snap["count"], 2)
        self.assertEqual(snap["tickCount"], 3)
        self.assertEqual(len(snap["tickFields"]), 10)
        self.assertEqual(len(snap["snapshots"]), 2)
        game = next(item for item in snap["games"] if item["gameId"] == "espn:1")
        self.assertEqual(game["homeTeam"]["name"], "Boston Celtics")
        self.assertEqual(game["market"]["moneyline"]["home"], -165)
        self.assertNotIn("noVig", game["market"])
        self.assertNotIn("implied", game["market"])
        self.assertNotIn("venue", game)
        self.assertEqual([tick[0] for tick in game["ticks"]], [5000, 7000])
        self.assertEqual(game["ticks"][0][1], -150)
        self.assertEqual(game["ticks"][1][1], -165)

        status, trail = await service.route(
            "GET", "/v1/ticks", "?gameId=espn:1", {}, None, self.env, fake_fetch, now_ms=8000
        )
        self.assertEqual(status, 200)
        self.assertEqual(trail["schema"], "sportsdataverse-ticks-v1")
        self.assertEqual(trail["count"], 2)

        status, alias = await service.route(
            "GET", "/v1/snapshot.json", "", {}, None, self.env, fake_fetch, now_ms=8000
        )
        self.assertEqual(status, 200)
        self.assertEqual(alias["schema"], "sportsdataverse-snapshot-v1")

        status, _ = await service.route(
            "POST", "/snapshot.json", "", {}, None, self.env, fake_fetch
        )
        self.assertEqual(status, 405)

    async def test_collect_then_modeling_data_and_health(self):
        status, summary = await self.collect()
        self.assertEqual(status, 200)
        self.assertTrue(summary["ok"])
        self.assertEqual(summary["storage"], "memory")
        self.assertEqual(summary["leaguesOk"], 2)
        self.assertEqual(summary["leaguesFailed"], 0)
        self.assertEqual(summary["gameCount"], 2)
        self.assertEqual(summary["gamesWithOdds"], 2)
        self.assertEqual(summary["errors"], [])
        self.assertEqual(len(summary["snapshots"]), 2)

        status, payload = await service.route(
            "GET", "/v1/modeling-data", "", {}, None, self.env, fake_fetch, now_ms=6000
        )
        self.assertEqual(status, 200)
        self.assertEqual(payload["schema"], "sportsdataverse-modeling-data-v1")
        self.assertEqual(payload["count"], 2)
        self.assertEqual(payload["totalMatched"], 2)
        self.assertEqual(len(payload["snapshots"]), 2)
        ids = [game["gameId"] for game in payload["games"]]
        self.assertEqual(ids, ["espn:1", "espn:2"])
        game = payload["games"][0]
        self.assertEqual(game["market"]["provider"], "ESPN BET")
        self.assertEqual(game["market"]["noVig"]["home"], round(odds.no_vig_probabilities({"home": -150, "away": 130})["home"], 6))

        status, filtered = await service.route(
            "GET", "/v1/modeling-data", "?league=nba&status=pre", {}, None, self.env, fake_fetch
        )
        self.assertEqual(status, 200)
        self.assertEqual(filtered["count"], 1)
        self.assertEqual(filtered["games"][0]["gameId"], "espn:1")
        self.assertEqual(filtered["snapshots"][0]["league"], "nba")
        self.assertEqual(filtered["filters"]["league"], "nba")

        status, limited = await service.route(
            "GET", "/v1/modeling-data", "?limit=1", {}, None, self.env, fake_fetch
        )
        self.assertEqual(limited["count"], 1)
        self.assertEqual(limited["totalMatched"], 2)

        status, filtered = await service.route(
            "GET", "/v1/modeling-data", "?sport=soccer&status=post", {}, None, self.env, fake_fetch
        )
        self.assertEqual(filtered["count"], 1)
        self.assertEqual(filtered["games"][0]["gameId"], "espn:2")

        status, health = await service.route(
            "GET", "/v1/health", "", {}, None, self.env, fake_fetch, now_ms=7000
        )
        self.assertEqual(status, 200)
        self.assertEqual(len(health["snapshots"]), 2)
        self.assertEqual(health["lastRun"]["gameCount"], 2)
        self.assertTrue(health["lastRun"]["ok"])
        self.assertEqual(health["snapshots"][0]["gamesWithOdds"], 1)

    async def test_collect_partial_failure(self):
        async def partial_fetch(url):
            if "basketball/nba" in url:
                return nba_payload()
            raise RuntimeError("HTTP 500")

        status, summary = await service.route(
            "POST", "/v1/collect", "", {"x-collector-token": "secret"}, None, self.env, partial_fetch
        )
        self.assertEqual(status, 200)
        self.assertFalse(summary["ok"])
        self.assertEqual(summary["leaguesOk"], 1)
        self.assertEqual(summary["leaguesFailed"], 1)
        self.assertEqual(summary["gameCount"], 1)
        self.assertIn("soccer/eng.1", summary["errors"][0])
        self.assertEqual(len(storage.memory_store()["snapshots"]), 1)

    async def test_storage_failure_falls_back_to_memory(self):
        class BrokenDB:
            def prepare(self, sql):
                raise RuntimeError("D1 unavailable")

        env = dict(self.env)
        env["DB"] = BrokenDB()
        status, summary = await service.route(
            "POST", "/v1/collect", "", {"x-collector-token": "secret"}, None, env, fake_fetch, now_ms=100
        )
        self.assertEqual(status, 200)
        self.assertEqual(summary["storage"], "memory-fallback")
        self.assertIn("D1 unavailable", summary["storageError"])
        self.assertEqual(len(storage.memory_store()["snapshots"]), 2)

        status, health = await service.route(
            "GET", "/v1/health", "", {}, None, env, fake_fetch, now_ms=100
        )
        self.assertEqual(status, 200)
        self.assertEqual(health["storage"], "d1")
        self.assertIn("D1 unavailable", health["storageError"])

    async def test_snapshot_falls_back_to_fly_when_storage_fails(self):
        class BrokenDB:
            def prepare(self, sql):
                raise RuntimeError("D1_ERROR: daily row read limit exceeded")

        env = dict(self.env)
        env["DB"] = BrokenDB()
        env["SNAPSHOT_FALLBACK_URL"] = "https://fly.fallback.test/snapshot.json"
        fallback = {
            "schema": "sportsdataverse-snapshot-v1",
            "generatedAt": 1234,
            "count": 1,
            "games": [{"gameId": "espn:1"}],
        }

        async def fetch_fallback(url):
            self.assertEqual(url, "https://fly.fallback.test/snapshot.json")
            return fallback

        status, payload = await service.route(
            "GET", "/snapshot.json", "", {}, None, env, fetch_fallback, now_ms=9000
        )
        self.assertEqual(status, 200)
        self.assertTrue(payload["fallback"])
        self.assertEqual(payload["fallbackSource"], "https://fly.fallback.test/snapshot.json")
        self.assertEqual(payload["servedBy"], "sportsdataverse-py")
        self.assertEqual(payload["games"], fallback["games"])

        status, health = await service.route(
            "GET", "/v1/health", "", {}, None, env, fetch_fallback, now_ms=9000
        )
        self.assertEqual(status, 200)
        self.assertEqual(health["snapshotFallbackUrl"], "https://fly.fallback.test/snapshot.json")

    async def test_direct_edge_get_and_post(self):
        status, payload = await service.route(
            "GET",
            "/v1/edge",
            "?probability=0.55&odds=-110&oppositeOdds=-110",
            {},
            None,
            self.env,
            fake_fetch,
        )
        self.assertEqual(status, 200)
        self.assertEqual(payload["schema"], "sportsdataverse-edge-v1")
        self.assertEqual(payload["mode"], "direct")
        self.assertEqual(payload["market"], "direct")
        self.assertAlmostEqual(payload["edgePct"], 5.0, places=4)
        self.assertAlmostEqual(payload["fairProbability"], 0.5, places=6)
        self.assertTrue(payload["noVigUsed"])
        self.assertTrue(payload["positiveEdge"])

        status, payload = await service.route(
            "GET", "/v1/edge", "?probability=0.55&odds=-110", {}, None, self.env, fake_fetch
        )
        self.assertEqual(status, 200)
        self.assertFalse(payload["noVigUsed"])
        self.assertAlmostEqual(payload["fairProbability"], 0.52381, places=5)

        status, payload = await service.route(
            "GET",
            "/v1/edge",
            "?modelProbability=0.6&probability=0.5&americanOdds=-110&odds=-200",
            {},
            None,
            self.env,
            fake_fetch,
        )
        self.assertEqual(status, 200)
        self.assertAlmostEqual(payload["modelProbability"], 0.6, places=6)
        self.assertEqual(payload["americanOdds"], -110)

        status, payload = await service.route(
            "POST",
            "/v1/edge",
            "",
            {"content-type": "application/json"},
            {"modelProbability": 0.6, "americanOdds": 150},
            self.env,
            fake_fetch,
        )
        self.assertEqual(status, 200)
        expected_ev = (0.6 * 1.5 - 0.4) * 100
        self.assertAlmostEqual(payload["expectedValuePct"], round(expected_ev, 4), places=4)
        self.assertTrue(payload["positiveEv"])

        status, payload = await service.route(
            "POST", "/v1/edge", "", {}, {"probability": 1.5, "odds": -110}, self.env, fake_fetch
        )
        self.assertEqual(status, 400)
        status, payload = await service.route(
            "POST", "/v1/edge", "", {}, ["not", "a", "dict"], self.env, fake_fetch
        )
        self.assertEqual(status, 400)

    async def test_game_edge_lookup(self):
        await self.collect()
        fair_home = odds.no_vig_probabilities({"home": -150, "away": 130})["home"]

        status, payload = await service.route(
            "POST",
            "/v1/edge",
            "",
            {},
            {"gameId": "espn:1", "side": "home", "modelProbability": 0.62},
            self.env,
            fake_fetch,
        )
        self.assertEqual(status, 200)
        self.assertEqual(payload["mode"], "game")
        self.assertEqual(payload["market"], "moneyline")
        self.assertEqual(payload["side"], "home")
        self.assertEqual(payload["gameId"], "espn:1")
        self.assertEqual(payload["league"], "nba")
        self.assertEqual(payload["gameLabel"], "NYK @ BOS")
        self.assertEqual(payload["americanOdds"], -150)
        self.assertTrue(payload["noVigUsed"])
        self.assertAlmostEqual(payload["fairProbability"], round(fair_home, 6), places=6)
        self.assertAlmostEqual(payload["edgePct"], round((0.62 - fair_home) * 100, 4), places=3)

        status, payload = await service.route(
            "GET",
            "/v1/edge",
            "?gameId=espn:1&side=away&market=spread&modelProbability=0.5",
            {},
            None,
            self.env,
            fake_fetch,
        )
        self.assertEqual(status, 200)
        self.assertEqual(payload["market"], "spread")
        self.assertEqual(payload["line"], 3.5)
        self.assertEqual(payload["americanOdds"], -110)
        self.assertAlmostEqual(payload["edgePct"], 0.0, places=4)

        status, payload = await service.route(
            "POST",
            "/v1/edge",
            "",
            {},
            {"gameId": "espn:1", "side": "over", "market": "total", "modelProbability": 0.55},
            self.env,
            fake_fetch,
        )
        self.assertEqual(status, 200)
        self.assertEqual(payload["market"], "total")
        self.assertEqual(payload["line"], 220.5)
        self.assertAlmostEqual(payload["edgePct"], 5.0, places=4)

        fair_draw = odds.no_vig_probabilities({"home": -120, "away": 300, "draw": 250})["draw"]
        status, payload = await service.route(
            "POST",
            "/v1/edge",
            "",
            {},
            {"gameId": "espn:2", "side": "draw", "modelProbability": 0.3},
            self.env,
            fake_fetch,
        )
        self.assertEqual(status, 200)
        self.assertEqual(payload["league"], "eng.1")
        self.assertEqual(payload["americanOdds"], 250)
        self.assertTrue(payload["noVigUsed"])
        self.assertAlmostEqual(payload["fairProbability"], round(fair_draw, 6), places=6)

        status, payload = await service.route(
            "POST",
            "/v1/edge",
            "",
            {},
            {"gameId": "missing", "side": "home", "modelProbability": 0.5},
            self.env,
            fake_fetch,
        )
        self.assertEqual(status, 404)

        status, payload = await service.route(
            "POST",
            "/v1/edge",
            "",
            {},
            {"gameId": "espn:1", "side": "draw", "modelProbability": 0.5},
            self.env,
            fake_fetch,
        )
        self.assertEqual(status, 400)

        status, payload = await service.route(
            "POST",
            "/v1/edge",
            "",
            {},
            {"gameId": "espn:1", "side": "home", "market": "bogus", "modelProbability": 0.5},
            self.env,
            fake_fetch,
        )
        self.assertEqual(status, 400)

    async def test_routing_edges(self):
        status, payload = await service.route(
            "OPTIONS", "/v1/edge", "", {}, None, self.env, fake_fetch
        )
        self.assertEqual(status, 204)
        self.assertIsNone(payload)

        for method, path, expected in (
            ("GET", "/v1/collect", 405),
            ("GET", "/v1/clear", 405),
            ("POST", "/v1/health", 405),
            ("POST", "/v1/modeling-data", 405),
            ("POST", "/v1/ticks", 405),
            ("DELETE", "/v1/edge", 405),
            ("GET", "/v1/nope", 404),
        ):
            status, _payload = await service.route(method, path, "", {}, None, self.env, fake_fetch)
            self.assertEqual(status, expected, (method, path))


if __name__ == "__main__":
    unittest.main()
