import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

import sbr_client


class SbrClientTests(unittest.TestCase):
    def test_endpoint_matches_pysbr(self):
        self.assertEqual(
            sbr_client.PY_SBR_ENDPOINT,
            "https://ms.production-us-east-1.bookmakersreview.com/ms-odds-v2/odds-v2-service",
        )

    def test_build_sportsbooks_query(self):
        q = sbr_client.build_sportsbooks_query(5, 1)
        self.assertIn("sportsbooks", q)
        self.assertIn("sitid: 5", q)
        self.assertIn("did: 1", q)

    def test_build_events_query(self):
        q = sbr_client.build_events_query(1000, 2000, [16, 5], 10)
        self.assertIn("events(dt", q)
        self.assertIn("between: [1000, 2000]", q)
        self.assertIn("lid: [16, 5]", q)
        self.assertIn("limit: 10", q)

    def test_build_events_query_no_leagues(self):
        q = sbr_client.build_events_query(1000, 2000, [], 5)
        self.assertNotIn("lid:", q)

    def test_build_current_lines_query(self):
        q = sbr_client.build_current_lines_query([1, 2], [83, 401], [20, 9])
        self.assertIn("eid: [1, 2]", q)
        self.assertIn("mtid: [83, 401]", q)
        self.assertIn("paid: [20, 9]", q)

    def test_parse_event(self):
        raw = {
            "eid": 4143414,
            "dt": 1700000000,
            "lid": 16,
            "des": "Jacksonville Jaguars@Minnesota Vikings",
            "league": {"nam": "NFL"},
            "participants": [
                {"partid": 1529, "ih": False, "source": {"name": "Jacksonville", "abbreviation": "JAC"}},
                {"partid": 1541, "ih": True, "source": {"name": "Minnesota", "abbreviation": "MIN"}},
            ],
        }
        parsed = sbr_client.parse_event(raw)
        self.assertEqual(parsed["eid"], 4143414)
        self.assertEqual(parsed["league"], "NFL")
        self.assertEqual(parsed["home"], "Minnesota")
        self.assertEqual(parsed["away"], "Jacksonville")
        self.assertEqual(parsed["eventKey"], "sbr:4143414")

    def test_parse_event_fallback_description(self):
        raw = {"eid": 1, "des": "Team A @ Team B"}
        parsed = sbr_client.parse_event(raw)
        self.assertEqual(parsed["home"], "Team B")
        self.assertEqual(parsed["away"], "Team A")

    def test_post_graphql_handles_errors(self):
        class FakeResponse:
            def __init__(self, body):
                self._body = body

            def read(self):
                return self._body.encode("utf-8")

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

        import urllib.request

        original = urllib.request.urlopen
        try:
            def fake_urlopen(req, timeout=15):
                return FakeResponse(json.dumps({"errors": [{"message": "boom"}], "data": None}))

            urllib.request.urlopen = fake_urlopen
            result = sbr_client.post_graphql("https://example", "query { x }")
            self.assertFalse(result["ok"])
            self.assertIn("boom", result["error"])
        finally:
            urllib.request.urlopen = original

    def test_post_graphql_success(self):
        class FakeResponse:
            def __init__(self, body):
                self._body = body

            def read(self):
                return self._body.encode("utf-8")

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

        import urllib.request

        original = urllib.request.urlopen
        try:
            def fake_urlopen(req, timeout=15):
                return FakeResponse(json.dumps({"data": {"sportsbooks": [{"sbid": 1}]}}))

            urllib.request.urlopen = fake_urlopen
            result = sbr_client.post_graphql("https://example", "query { sportsbooks { sbid } }")
            self.assertTrue(result["ok"])
            self.assertEqual(result["data"]["sportsbooks"][0]["sbid"], 1)
        finally:
            urllib.request.urlopen = original


if __name__ == "__main__":
    unittest.main()
