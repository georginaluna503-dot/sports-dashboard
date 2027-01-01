"""Odds math for modeling and edge checks.

Pure Python so it runs in Cloudflare Python Workers and plain CPython tests.
"""

import math

MIN_AMERICAN = 100
MAX_AMERICAN = 1_000_000


def _finite(value):
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, str):
        text = value.strip().replace("+", "")
        if not text:
            return None
        try:
            value = float(text)
        except ValueError:
            return None
    if not isinstance(value, (int, float)):
        return None
    number = float(value)
    if not math.isfinite(number):
        return None
    return number


def parse_american_odds(value):
    """Return an integer American price, or None when the value is not valid."""
    number = _finite(value)
    if number is None or number == 0:
        return None
    if abs(number) < MIN_AMERICAN or abs(number) > MAX_AMERICAN:
        return None
    return int(round(number))


def american_to_implied(american_odds):
    price = parse_american_odds(american_odds)
    if price is None:
        raise ValueError("American odds must be an integer with abs(value) >= 100")
    if price < 0:
        return abs(price) / (abs(price) + 100.0)
    return 100.0 / (price + 100.0)


def american_to_decimal(american_odds):
    price = parse_american_odds(american_odds)
    if price is None:
        raise ValueError("American odds must be an integer with abs(value) >= 100")
    if price > 0:
        return 1.0 + price / 100.0
    return 1.0 + 100.0 / abs(price)


def american_from_probability(probability):
    prob = _probability(probability, "probability")
    if prob <= 0.0 or prob >= 1.0:
        raise ValueError("probability must be between 0 and 1, exclusive")
    if prob >= 0.5:
        price = round(-100.0 * prob / (1.0 - prob))
        return -max(MIN_AMERICAN, abs(int(price)))
    price = round(100.0 * (1.0 - prob) / prob)
    return max(MIN_AMERICAN, int(price))


def implied_probabilities(odds_by_side):
    out = {}
    for side, value in (odds_by_side or {}).items():
        price = parse_american_odds(value)
        if price is not None:
            out[side] = american_to_implied(price)
    return out


def no_vig_probabilities(odds_by_side):
    """Remove the bookmaker margin across two or more sides. None if too few lines."""
    implied = implied_probabilities(odds_by_side)
    if len(implied) < 2:
        return None
    total = sum(implied.values())
    if total <= 0:
        return None
    return {side: value / total for side, value in implied.items()}


def fair_probability_for_side(american_odds, other_odds_list=None):
    """Return (fair_probability, no_vig_used) for one side of a market."""
    price = parse_american_odds(american_odds)
    if price is None:
        raise ValueError("American odds must be an integer with abs(value) >= 100")
    side_map = {"side": price}
    for index, other in enumerate(other_odds_list or []):
        other_price = parse_american_odds(other)
        if other_price is not None:
            side_map[f"other{index}"] = other_price
    normalized = no_vig_probabilities(side_map)
    if normalized and "side" in normalized:
        return normalized["side"], True
    return american_to_implied(price), False


def _probability(value, name):
    number = _finite(value)
    if number is None:
        raise ValueError(f"{name} must be a number between 0 and 1")
    if number < 0.0 or number > 1.0:
        raise ValueError(f"{name} must be between 0 and 1")
    return number


def _round(value, places):
    if value is None:
        return None
    return round(float(value), places)


def calculate_edge(
    model_probability,
    american_odds,
    fair_probability=None,
    no_vig_used=False,
):
    """Compare a model probability with a market price.

    edgePct is the difference in probability points (model minus fair).
    expectedValuePct is the expected profit per 100 units staked.
    kellyFraction is the full-Kelly stake as a fraction of bankroll, floored at 0.
    """
    probability = _probability(model_probability, "modelProbability")
    price = parse_american_odds(american_odds)
    if price is None:
        raise ValueError("American odds must be an integer with abs(value) >= 100")

    implied = american_to_implied(price)
    if fair_probability is None:
        fair = implied
    else:
        fair = _probability(fair_probability, "fairProbability")

    decimal = american_to_decimal(price)
    edge_probability = probability - fair
    expected_value = probability * (decimal - 1.0) - (1.0 - probability)
    kelly = 0.0
    if decimal > 1.0:
        kelly = max(0.0, (probability * decimal - 1.0) / (decimal - 1.0))

    return {
        "modelProbability": _round(probability, 6),
        "americanOdds": price,
        "impliedProbability": _round(implied, 6),
        "fairProbability": _round(fair, 6),
        "fairAmericanOdds": american_from_probability(fair) if 0.0 < fair < 1.0 else None,
        "decimalOdds": _round(decimal, 4),
        "edgePct": _round(edge_probability * 100.0, 4),
        "expectedValuePct": _round(expected_value * 100.0, 4),
        "kellyFraction": _round(kelly, 6),
        "kellyPct": _round(kelly * 100.0, 2),
        "positiveEdge": edge_probability > 0.0,
        "positiveEv": expected_value > 0.0,
        "noVigUsed": bool(no_vig_used),
    }
