import sys
import unittest
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

import collector

NEW_ODDS = {
    "provider": {"name": "DraftKings"},
    "details": "KC -10.5",
    "overUnder": 36.5,
    "spread": -10.5,
    "moneyline": {
        "home": {"close": {"odds": "-620"}, "open": {"odds": "-142"}},
        "away": {"close": {"odds": "+455"}, "open": {"odds": "+120"}},
    },
    "pointSpread": {
        "home": {
            "close": {"line": "-10.5", "odds": "-110"},
            "open": {"line": "-2.5", "odds": "-110"},
        },
        "away": {
            "close": {"line": "+10.5", "odds": "-109"},
            "open": {"line": "+2.5", "odds": "-110"},
        },
    },
    "total": {
        "over": {
            "close": {"line": "o36.5", "odds": "-116"},
            "open": {"line": "o45.5", "odds": "-110"},
        },
        "under": {
            "close": {"line": "u36.5", "odds": "-103"},
            "open": {"line": "u45.5", "odds": "-110"},
        },
    },
}

OLD_ODDS = {
    "provider": {"name": "OldBook"},
    "details": "Draw",
    "overUnder": 2.5,
    "spread": -0.5,
    "homeTeamOdds": {"moneyLine": -150, "spreadOdds": -120},
    "awayTeamOdds": {"moneyLine": 400, "spreadOdds": 100},
    "drawOdds": {"moneyLine": 280},
    "overOdds": -105,
    "underOdds": -115,
}


def event(event_id, date, odds, home_score=None, away_score=None, completed=False, state="pre"):
    return {
        "id": event_id,
        "date": date,
        "shortName": "NE @ KC",
        "status": {
            "type": {
                "state": state,
                "completed": completed,
                "shortDetail": "Final" if completed else "Pre",
            }
        },
        "competitions": [
            {
                "neutralSite": False,
                "venue": {"fullName": "Test Stadium"},
                "status": {
                    "type": {
                        "state": state,
                        "completed": completed,
                        "shortDetail": "Final" if completed else "Pre",
                    }
                },
                "competitors": [
                    {
                        "homeAway": "home",
                        "score": home_score,
                        "records": [{"type": "total", "summary": "10-4"}],
                        "team": {
                            "id": "12",
                            "displayName": "Kansas City Chiefs",
                            "shortDisplayName": "Chiefs",
                            "abbreviation": "KC",
                        },
                    },
                    {
                        "homeAway": "away",
                        "score": away_score,
                        "records": [{"summary": "6-8"}],
                        "team": {
                            "id": "17",
                            "displayName": "New England Patriots",
                            "shortDisplayName": "Patriots",
                            "abbreviation": "NE",
                        },
                    },
                ],
                "odds": odds,
            }
        ],
    }


def payload():
    return {
        "events": [
            event("401873139", "2026-12-22T01:15Z", [{"provider": {"name": "Only"}}, NEW_ODDS]),
            event("old1", "2026-12-21T20:00Z", [OLD_ODDS]),
            event("noOdds1", "2026-12-20T20:00Z", None, "110", "102", True, "post"),
            {"id": "bad1", "competitions": []},
        ]
    }


NBA = {"sport": "basketball", "league": "nba", "label": "NBA"}
NFL = {"sport": "football", "league": "nfl", "label": "NFL"}
EPL = {"sport": "soccer", "league": "eng.1", "label": "EPL"}


class CollectorTests(unittest.TestCase):
    def test_parse_leagues(self):
        parsed = collector.parse_leagues("basketball/nba, soccer/eng.1:EPL,bad,football/nfl,basketball/nba")
        self.assertEqual(
            parsed,
            [
                {"sport": "basketball", "league": "nba", "label": "NBA"},
                {"sport": "soccer", "league": "eng.1", "label": "EPL"},
                {"sport": "football", "league": "nfl", "label": "NFL"},
            ],
        )
        self.assertEqual(len(collector.parse_leagues("")), len(collector.DEFAULT_LEAGUES))
        self.assertEqual(len(collector.parse_leagues("bad-only")), len(collector.DEFAULT_LEAGUES))

    def test_select_leagues_rotates(self):
        leagues = collector.DEFAULT_LEAGUES
        seen = set()
        window = collector.ROTATION_WINDOW_MS
        for index in range(3):
            picked = collector.select_leagues(leagues, index * window, 3)
            self.assertEqual(len(picked), 3)
            for entry in picked:
                seen.add(f"{entry['sport']}/{entry['league']}")
        self.assertEqual(len(seen), 9)
        self.assertEqual(len(collector.select_leagues(leagues, 0, 20)), 9)
        self.assertEqual(len(collector.select_leagues(leagues, 0, 0)), 9)

    def test_base_urls_and_scoreboard_urls(self):
        self.assertEqual(
            collector.base_urls(None),
            ["https://site.api.espn.com", "https://site.web.api.espn.com"],
        )
        self.assertEqual(collector.base_urls("https://a.test/"), ["https://a.test"])
        urls = collector.scoreboard_urls(NBA, ["https://a.test/"])
        self.assertEqual(
            urls,
            ["https://a.test/apis/site/v2/sports/basketball/nba/scoreboard?limit=100"],
        )

    def test_parse_iso_ms(self):
        expected = int(datetime(2026, 12, 22, 1, 15, tzinfo=timezone.utc).timestamp() * 1000)
        self.assertEqual(collector.parse_iso_ms("2026-12-22T01:15Z"), expected)
        self.assertEqual(collector.parse_iso_ms("2026-12-21T20:15:00-05:00"), expected)
        self.assertIsNone(collector.parse_iso_ms("not-a-date"))
        self.assertIsNone(collector.parse_iso_ms(None))

    def test_normalize_scoreboard_new_odds_shape(self):
        games = collector.normalize_scoreboard(payload(), NFL, 1_700_000_000_000)
        self.assertEqual([game["gameId"] for game in games], ["espn:401873139", "espn:old1", "espn:noOdds1"])
        game = games[0]
        self.assertEqual(game["league"], "nfl")
        self.assertEqual(game["sport"], "football")
        self.assertEqual(game["name"], "NE @ KC")
        self.assertEqual(game["homeTeam"]["name"], "Kansas City Chiefs")
        self.assertEqual(game["homeTeam"]["abbreviation"], "KC")
        self.assertEqual(game["homeTeam"]["record"], "10-4")
        self.assertEqual(game["awayTeam"]["abbreviation"], "NE")
        self.assertEqual(game["awayTeam"]["record"], "6-8")
        self.assertEqual(game["startMs"], collector.parse_iso_ms("2026-12-22T01:15Z"))
        self.assertEqual(game["status"], "pre")
        self.assertFalse(game["completed"])
        self.assertEqual(game["venue"], "Test Stadium")
        self.assertEqual(game["capturedAt"], 1_700_000_000_000)

        market = game["market"]
        self.assertEqual(market["provider"], "DraftKings")
        self.assertEqual(market["details"], "KC -10.5")
        self.assertEqual(market["moneyline"]["home"], -620)
        self.assertEqual(market["moneyline"]["away"], 455)
        self.assertEqual(market["moneyline"]["openHome"], -142)
        self.assertEqual(market["moneyline"]["openAway"], 120)
        self.assertIsNone(market["moneyline"]["draw"])
        self.assertEqual(market["spread"]["line"], -10.5)
        self.assertEqual(market["spread"]["homeOdds"], -110)
        self.assertEqual(market["spread"]["awayOdds"], -109)
        self.assertEqual(market["spread"]["openLine"], -2.5)
        self.assertEqual(market["total"]["line"], 36.5)
        self.assertEqual(market["total"]["overOdds"], -116)
        self.assertEqual(market["total"]["underOdds"], -103)
        self.assertEqual(market["total"]["openLine"], 45.5)
        self.assertAlmostEqual(market["noVig"]["home"] + market["noVig"]["away"], 1.0, places=5)
        self.assertIsNone(market["noVig"]["draw"])
        self.assertAlmostEqual(market["noVig"]["spreadHome"] + market["noVig"]["spreadAway"], 1.0, places=5)
        self.assertAlmostEqual(market["noVig"]["over"] + market["noVig"]["under"], 1.0, places=5)

    def test_normalize_scoreboard_old_odds_shape_and_three_way(self):
        games = collector.normalize_scoreboard(payload(), EPL, 1_700_000_000_000)
        market = games[1]["market"]
        self.assertEqual(market["provider"], "OldBook")
        self.assertEqual(market["moneyline"]["home"], -150)
        self.assertEqual(market["moneyline"]["away"], 400)
        self.assertEqual(market["moneyline"]["draw"], 280)
        self.assertEqual(market["spread"]["line"], -0.5)
        self.assertEqual(market["spread"]["homeOdds"], -120)
        self.assertEqual(market["spread"]["awayOdds"], 100)
        self.assertEqual(market["total"]["line"], 2.5)
        self.assertEqual(market["total"]["overOdds"], -105)
        self.assertEqual(market["total"]["underOdds"], -115)
        self.assertAlmostEqual(market["implied"]["home"], 0.6, places=5)
        self.assertAlmostEqual(
            market["noVig"]["home"] + market["noVig"]["away"] + market["noVig"]["draw"],
            1.0,
            places=4,
        )
        self.assertIsNone(market["moneyline"]["openHome"])

    def test_normalize_scoreboard_no_odds_and_completed(self):
        games = collector.normalize_scoreboard(payload(), NBA, 1_700_000_000_000)
        game = games[2]
        self.assertEqual(game["gameId"], "espn:noOdds1")
        self.assertIsNone(game["market"])
        self.assertEqual(game["status"], "post")
        self.assertTrue(game["completed"])
        self.assertEqual(game["score"], {"home": 110, "away": 102})

    def test_parse_market_rejects_empty_and_skips(self):
        self.assertIsNone(collector.parse_market({}))
        self.assertIsNone(collector.parse_market({"provider": {"name": "Only"}, "details": "x"}))
        self.assertIsNone(collector.pick_market(None))
        self.assertIsNone(collector.pick_market([None, {}]))
        picked = collector.pick_market([{"provider": {"name": "Empty"}}, OLD_ODDS])
        self.assertEqual(picked["provider"], "OldBook")
        self.assertEqual(collector.pick_market([NEW_ODDS])["provider"], "DraftKings")
        # The three-way entry has more complete fields, so it wins the tie-break.
        self.assertEqual(collector.pick_market([NEW_ODDS, OLD_ODDS])["provider"], "OldBook")


class MergeSnapshotTests(unittest.TestCase):
    def test_pregame_market_updates_and_missing_odds_keep_old(self):
        old = [{"gameId": "espn:1", "status": "pre", "market": {"provider": "A"}}]
        new = [{"gameId": "espn:1", "status": "pre", "market": None}]
        merged = collector.merge_snapshot_games(old, new)
        self.assertEqual(merged[0]["market"], {"provider": "A"})
        self.assertFalse(merged[0]["marketFrozen"])
        newer = [{"gameId": "espn:1", "status": "pre", "market": {"provider": "B"}}]
        self.assertEqual(collector.merge_snapshot_games(old, newer)[0]["market"], {"provider": "B"})

    def test_live_game_freezes_last_pregame_market(self):
        old = [{"gameId": "espn:1", "status": "pre", "capturedAt": 100, "market": {"provider": "A", "moneyline": {"home": -150}}}]
        live = [{"gameId": "espn:1", "status": "in", "capturedAt": 200, "market": {"provider": "Live", "moneyline": {"home": -200}}}]
        merged = collector.merge_snapshot_games(old, live)
        self.assertEqual(merged[0]["market"]["provider"], "A")
        self.assertTrue(merged[0]["marketFrozen"])
        self.assertEqual(merged[0]["marketCapturedAt"], 100)
        post = [{"gameId": "espn:1", "status": "post", "completed": True, "capturedAt": 300, "market": None}]
        again = collector.merge_snapshot_games(merged, post)
        self.assertEqual(again[0]["market"]["provider"], "A")
        self.assertTrue(again[0]["marketFrozen"])
        self.assertEqual(again[0]["marketCapturedAt"], 100)

    def test_new_game_and_post_without_prior_market(self):
        new = [{"gameId": "espn:2", "status": "pre", "market": {"provider": "A"}}]
        self.assertEqual(collector.merge_snapshot_games([], new), new)
        old = [{"gameId": "espn:3", "status": "post", "completed": True, "market": None}]
        game = [{"gameId": "espn:3", "status": "post", "completed": True, "market": None}]
        merged = collector.merge_snapshot_games(old, game)
        self.assertFalse(merged[0].get("marketFrozen"))
        self.assertNotIn("market", merged[0])


class AsyncCollectorTests(unittest.IsolatedAsyncioTestCase):
    async def test_collect_league_falls_back_to_second_host(self):
        calls = []

        async def fake_fetch(url):
            calls.append(url)
            if "site.api.espn.com" in url:
                raise RuntimeError("HTTP 403")
            return payload()

        games, used_url = await collector.collect_league(NFL, fake_fetch, captured_at_ms=123)
        self.assertEqual(len(calls), 2)
        self.assertIn("site.web.api.espn.com", used_url)
        self.assertIn("football/nfl/scoreboard", used_url)
        self.assertEqual(len(games), 3)
        self.assertEqual(games[0]["capturedAt"], 123)

    async def test_collect_league_failure_records_urls(self):
        async def fake_fetch(url):
            raise RuntimeError("HTTP 403")

        with self.assertRaises(collector.CollectorError) as ctx:
            await collector.collect_league(NFL, fake_fetch)
        self.assertIn("site.api.espn.com", str(ctx.exception))
        self.assertIn("site.web.api.espn.com", str(ctx.exception))

    async def test_collect_league_rejects_bad_payload(self):
        async def fake_fetch(url):
            return {"noEvents": True}

        with self.assertRaises(collector.CollectorError) as ctx:
            await collector.collect_league(NBA, fake_fetch, base_override="https://mock.test")
        self.assertIn("no events list", str(ctx.exception))
        self.assertIn("https://mock.test", str(ctx.exception))

    async def test_collect_league_uses_base_override(self):
        async def fake_fetch(url):
            self.assertEqual(
                url,
                "https://mock.test/apis/site/v2/sports/basketball/nba/scoreboard?limit=100",
            )
            return {"events": []}

        games, used_url = await collector.collect_league(NBA, fake_fetch, base_override=["https://mock.test"])
        self.assertEqual(games, [])
        self.assertTrue(used_url.startswith("https://mock.test/"))


if __name__ == "__main__":
    unittest.main()
