import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

import enrichment


class EnrichmentTests(unittest.TestCase):
    def snapshot(self):
        return [
            {
                "league": "nba",
                "sport": "basketball",
                "label": "NBA",
                "capturedAt": 1000,
                "games": [
                    {
                        "gameId": "g1",
                        "sport": "basketball",
                        "league": "nba",
                        "leagueLabel": "NBA",
                        "name": "NYK @ BOS",
                        "startMs": 2000,
                        "status": "pre",
                        "completed": False,
                        "homeTeam": {"name": "Boston Celtics", "shortName": "Celtics", "abbreviation": "BOS"},
                        "awayTeam": {"name": "New York Knicks", "shortName": "Knicks", "abbreviation": "NYK"},
                        "market": {
                            "provider": "ESPN BET",
                            "moneyline": {"home": -150, "away": 130, "openHome": -130, "openAway": 110},
                            "spread": {"line": -3.5, "homeOdds": -110, "awayOdds": -110},
                            "total": {"line": 220.5, "overOdds": -110, "underOdds": -110},
                        },
                    },
                    {
                        "gameId": "g2",
                        "sport": "basketball",
                        "league": "nba",
                        "leagueLabel": "NBA",
                        "name": "MIA @ BOS",
                        "startMs": 1000,
                        "status": "post",
                        "completed": True,
                        "homeTeam": {"name": "Boston Celtics", "shortName": "Celtics", "abbreviation": "BOS"},
                        "awayTeam": {"name": "Miami Heat", "shortName": "Heat", "abbreviation": "MIA"},
                        "score": {"home": 110, "away": 100},
                    },
                    {
                        "gameId": "g3",
                        "sport": "basketball",
                        "league": "nba",
                        "leagueLabel": "NBA",
                        "name": "NYK @ MIA",
                        "startMs": 500,
                        "status": "post",
                        "completed": True,
                        "homeTeam": {"name": "Miami Heat", "shortName": "Heat", "abbreviation": "MIA"},
                        "awayTeam": {"name": "New York Knicks", "shortName": "Knicks", "abbreviation": "NYK"},
                        "score": {"home": 98, "away": 105},
                    },
                ],
            }
        ]

    def test_market_enrichment_contains_no_vig_and_movement(self):
        data = enrichment.build_enrichment(self.snapshot(), 5000)
        assert data["schema"] == "sportsdataverse-enrichment-v1"
        assert data["count"] == 3
        game = next(item for item in data["games"] if item["gameId"] == "g1")
        market = game["market"]
        assert market["moneyline"]["fair"]["home"] > market["moneyline"]["fair"]["away"]
        assert market["moneyline"]["fairOdds"]["home"] < 0
        assert market["moneyline"]["holdPct"] > 0
        assert market["movement"]["homeProbDelta"] > 0
        assert market["total"]["fairOdds"]["over"] == -100
        assert game["model"]["modelHomeProbability"] > 0.5

    def test_team_stats_and_filters(self):
        data = enrichment.build_enrichment(self.snapshot(), 5000, games={"g2"})
        assert data["count"] == 1
        game = data["games"][0]
        assert game["homeStats"]["wins"] == 1
        assert game["homeStats"]["avgMargin"] == 10.0
        assert game["awayStats"]["losses"] == 2
        teams = {team["key"]: team for team in data["teams"]}
        assert teams["BOS"]["rating"] > teams["MIA"]["rating"]


if __name__ == "__main__":
    unittest.main()
