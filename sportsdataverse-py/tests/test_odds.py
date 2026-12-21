import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

import odds


class OddsTests(unittest.TestCase):
    def test_parse_american_odds(self):
        self.assertEqual(odds.parse_american_odds("-110"), -110)
        self.assertEqual(odds.parse_american_odds("+150"), 150)
        self.assertEqual(odds.parse_american_odds(-110.4), -110)
        self.assertEqual(odds.parse_american_odds(100), 100)
        for bad in (None, "", "abc", 0, 50, -99, True, float("nan"), 2_000_000):
            self.assertIsNone(odds.parse_american_odds(bad), bad)

    def test_implied_and_decimal(self):
        self.assertAlmostEqual(odds.american_to_implied(-110), 110 / 210, places=9)
        self.assertAlmostEqual(odds.american_to_implied(150), 0.4, places=9)
        self.assertAlmostEqual(odds.american_to_decimal(-110), 1 + 100 / 110, places=9)
        self.assertAlmostEqual(odds.american_to_decimal(150), 2.5, places=9)
        with self.assertRaises(ValueError):
            odds.american_to_implied(0)
        with self.assertRaises(ValueError):
            odds.american_to_decimal(50)

    def test_no_vig_probabilities(self):
        two_way = odds.no_vig_probabilities({"home": -110, "away": -110})
        self.assertAlmostEqual(two_way["home"], 0.5, places=9)
        self.assertAlmostEqual(two_way["away"], 0.5, places=9)
        three_way = odds.no_vig_probabilities({"home": -120, "away": 300, "draw": 250})
        self.assertAlmostEqual(sum(three_way.values()), 1.0, places=9)
        self.assertIsNone(odds.no_vig_probabilities({"home": -110}))
        self.assertIsNone(odds.no_vig_probabilities({"home": None}))

    def test_implied_probabilities(self):
        implied = odds.implied_probabilities({"home": "-150", "away": 130, "draw": None})
        self.assertAlmostEqual(implied["home"], 0.6, places=9)
        self.assertAlmostEqual(implied["away"], 100 / 230, places=9)
        self.assertNotIn("draw", implied)

    def test_fair_probability_for_side(self):
        fair, used = odds.fair_probability_for_side(-110, [-110])
        self.assertAlmostEqual(fair, 0.5, places=9)
        self.assertTrue(used)
        fair, used = odds.fair_probability_for_side(-110, [])
        self.assertAlmostEqual(fair, 110 / 210, places=9)
        self.assertFalse(used)
        fair, used = odds.fair_probability_for_side(300, [-120, 250])
        expected = odds.no_vig_probabilities({"home": 300, "a": -120, "b": 250})["home"]
        self.assertAlmostEqual(fair, expected, places=9)
        self.assertTrue(used)

    def test_american_from_probability(self):
        self.assertEqual(odds.american_from_probability(0.6), -150)
        self.assertEqual(odds.american_from_probability(0.4), 150)
        self.assertEqual(odds.american_from_probability(0.25), 300)
        self.assertEqual(odds.american_from_probability(0.5), -100)
        with self.assertRaises(ValueError):
            odds.american_from_probability(0)

    def test_calculate_edge_positive(self):
        result = odds.calculate_edge(0.55, -110, fair_probability=0.5, no_vig_used=True)
        self.assertEqual(result["americanOdds"], -110)
        self.assertAlmostEqual(result["impliedProbability"], 0.52381, places=5)
        self.assertAlmostEqual(result["fairProbability"], 0.5, places=6)
        self.assertEqual(result["fairAmericanOdds"], -100)
        self.assertAlmostEqual(result["edgePct"], 5.0, places=4)
        self.assertAlmostEqual(result["expectedValuePct"], 5.0, places=3)
        self.assertAlmostEqual(result["kellyFraction"], 0.055, places=5)
        self.assertTrue(result["positiveEdge"])
        self.assertTrue(result["positiveEv"])
        self.assertTrue(result["noVigUsed"])

    def test_calculate_edge_negative(self):
        result = odds.calculate_edge(0.45, -110, fair_probability=0.5)
        self.assertAlmostEqual(result["edgePct"], -5.0, places=4)
        self.assertAlmostEqual(result["expectedValuePct"], -14.0909, places=3)
        self.assertEqual(result["kellyFraction"], 0.0)
        self.assertFalse(result["positiveEdge"])
        self.assertFalse(result["positiveEv"])
        self.assertFalse(result["noVigUsed"])

    def test_calculate_edge_uses_raw_implied_without_fair(self):
        result = odds.calculate_edge(0.55, -110)
        self.assertAlmostEqual(result["fairProbability"], 0.52381, places=5)
        self.assertFalse(result["noVigUsed"])

    def test_validation(self):
        for bad in (-0.1, 1.1, "x", True, None):
            with self.assertRaises(ValueError):
                odds.calculate_edge(bad, -110)
        with self.assertRaises(ValueError):
            odds.calculate_edge(0.5, 0)
        with self.assertRaises(ValueError):
            odds.calculate_edge(0.5, -110, fair_probability=2)


if __name__ == "__main__":
    unittest.main()
