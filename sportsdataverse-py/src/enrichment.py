"""Model and market enrichment for sportsdataverse snapshots.

The Cloudflare Python Worker computes these fields as a fallback enrichment
source. The Neon Sportsdataverse Function has the same enrichment contract in
TypeScript so both providers return the same schema.
"""

import math

ENRICHMENT_SCHEMA = "sportsdataverse-enrichment-v1"
DEFAULT_ENRICHMENT_LIMIT = 500
MAX_ENRICHMENT_LIMIT = 5000


def _dict(value):
    return value if isinstance(value, dict) else {}


def _num(value):
    if value is None or isinstance(value, bool) or value == "":
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def _round(value, places=4):
    if value is None or not isinstance(value, (int, float)) or not math.isfinite(value):
        return None
    return round(float(value), places)


def american_to_probability(price):
    price = _num(price)
    if price is None or price == 0 or abs(price) < 100:
        return None
    if price < 0:
        return abs(price) / (abs(price) + 100.0)
    return 100.0 / (price + 100.0)


def probability_to_american(prob):
    prob = _num(prob)
    if prob is None or prob <= 0.0 or prob >= 1.0:
        return None
    if prob >= 0.5:
        return int(round(-100.0 * prob / (1.0 - prob)))
    return int(round(100.0 * (1.0 - prob) / prob))


def no_vig_probabilities(raw):
    """Normalize implied probabilities so they sum to 1."""
    valid = {key: value for key, value in (raw or {}).items() if _num(value) is not None and _num(value) > 0}
    total = sum(valid.values())
    if not valid or total <= 0:
        return {}
    return {key: value / total for key, value in valid.items()}


def _market_enrichment(market):
    if not isinstance(market, dict):
        return None
    ml = _dict(market.get("moneyline"))
    spread = _dict(market.get("spread"))
    total = _dict(market.get("total"))

    ml_prices = {
        "home": ml.get("home"),
        "away": ml.get("away"),
        "draw": ml.get("draw"),
    }
    ml_implied = {side: american_to_probability(price) for side, price in ml_prices.items()}
    ml_valid = {side: prob for side, prob in ml_implied.items() if prob is not None}
    ml_fair = no_vig_probabilities(ml_valid)
    ml_fair_odds = {side: probability_to_american(prob) for side, prob in ml_fair.items()}
    hold = None
    if len(ml_valid) >= 2:
        hold = sum(ml_valid.values()) - 1.0

    movement = {}
    open_prices = {
        "home": ml.get("openHome"),
        "away": ml.get("openAway"),
        "draw": ml.get("openDraw"),
    }
    for side in ("home", "away", "draw"):
        current_prob = ml_implied.get(side)
        open_prob = american_to_probability(open_prices.get(side))
        if current_prob is not None and open_prob is not None:
            movement[f"{side}ProbDelta"] = _round(current_prob - open_prob, 5)

    spread_prices = {"home": spread.get("homeOdds"), "away": spread.get("awayOdds")}
    spread_implied = {side: american_to_probability(price) for side, price in spread_prices.items()}
    spread_valid = {side: prob for side, prob in spread_implied.items() if prob is not None}
    spread_fair = no_vig_probabilities(spread_valid)

    total_prices = {"over": total.get("overOdds"), "under": total.get("underOdds")}
    total_implied = {side: american_to_probability(price) for side, price in total_prices.items()}
    total_valid = {side: prob for side, prob in total_implied.items() if prob is not None}
    total_fair = no_vig_probabilities(total_valid)

    return {
        "provider": str(market.get("provider") or ""),
        "moneyline": {
            "prices": ml_prices,
            "implied": {side: _round(prob, 5) for side, prob in ml_implied.items() if prob is not None},
            "fair": {side: _round(prob, 5) for side, prob in ml_fair.items()},
            "fairOdds": ml_fair_odds,
            "holdPct": _round(hold * 100.0, 3) if hold is not None else None,
        },
        "movement": movement,
        "spread": {
            "line": _num(spread.get("line")),
            "prices": spread_prices,
            "implied": {side: _round(prob, 5) for side, prob in spread_implied.items() if prob is not None},
            "fair": {side: _round(prob, 5) for side, prob in spread_fair.items()},
            "fairOdds": {side: probability_to_american(prob) for side, prob in spread_fair.items()},
        },
        "total": {
            "line": _num(total.get("line")),
            "prices": total_prices,
            "implied": {side: _round(prob, 5) for side, prob in total_implied.items() if prob is not None},
            "fair": {side: _round(prob, 5) for side, prob in total_fair.items()},
            "fairOdds": {side: probability_to_american(prob) for side, prob in total_fair.items()},
        },
        "complete": bool(ml_valid) and (_num(spread.get("line")) is not None or _num(total.get("line")) is not None),
        "holdPct": _round(hold * 100.0, 3) if hold is not None else None,
    }


def _team_key(team):
    team = _dict(team)
    return str(team.get("abbreviation") or team.get("shortName") or team.get("name") or "").strip()


def _team_label(team):
    team = _dict(team)
    return str(team.get("name") or team.get("shortName") or team.get("abbreviation") or "").strip()


def _empty_team_row(snapshot_league, team):
    return {
        "league": snapshot_league,
        "key": _team_key(team),
        "name": _team_label(team),
        "abbreviation": str(_dict(team).get("abbreviation") or ""),
        "games": 0,
        "wins": 0,
        "losses": 0,
        "draws": 0,
        "pointsFor": 0.0,
        "pointsAgainst": 0.0,
        "homeGames": 0,
        "awayGames": 0,
        "form": [],
    }


def _build_team_stats(snapshots):
    rows = {}
    completed_games = []
    for snapshot in snapshots or []:
        if not isinstance(snapshot, dict):
            continue
        league = str(snapshot.get("league") or "")
        for game in snapshot.get("games") or []:
            if not isinstance(game, dict):
                continue
            score = _dict(game.get("score"))
            home_score = _num(score.get("home"))
            away_score = _num(score.get("away"))
            start_ms = _num(game.get("startMs"))
            if not game.get("completed") or home_score is None or away_score is None:
                continue
            completed_games.append((start_ms or 0, league, game, home_score, away_score))
    completed_games.sort(key=lambda item: (item[0], str(item[2].get("gameId") or "")))

    for _start, league, game, home_score, away_score in completed_games:
        home = _dict(game.get("homeTeam"))
        away = _dict(game.get("awayTeam"))
        for side, team, own, other in (
            ("home", home, home_score, away_score),
            ("away", away, away_score, home_score),
        ):
            key = _team_key(team)
            if not key:
                continue
            row_key = f"{league}|{key}"
            row = rows.get(row_key)
            if row is None:
                row = _empty_team_row(league, team)
                rows[row_key] = row
            row["games"] += 1
            if side == "home":
                row["homeGames"] += 1
            else:
                row["awayGames"] += 1
            row["pointsFor"] += own
            row["pointsAgainst"] += other
            if own > other:
                row["wins"] += 1
                row["form"].append("W")
            elif own < other:
                row["losses"] += 1
                row["form"].append("L")
            else:
                row["draws"] += 1
                row["form"].append("D")

    out = []
    for row in rows.values():
        games = row["games"] or 1
        margin = (row["pointsFor"] - row["pointsAgainst"]) / games
        win_pct = (row["wins"] + 0.5 * row["draws"]) / games
        rating = 1500.0 + win_pct * 200.0 + margin * 20.0
        row["avgPointsFor"] = _round(row["pointsFor"] / games, 2)
        row["avgPointsAgainst"] = _round(row["pointsAgainst"] / games, 2)
        row["avgMargin"] = _round(margin, 2)
        row["winPct"] = _round(win_pct, 4)
        row["rating"] = _round(rating, 1)
        row["form"] = row["form"][-5:]
        row["pointsFor"] = _round(row["pointsFor"], 2)
        row["pointsAgainst"] = _round(row["pointsAgainst"], 2)
        out.append(row)
    out.sort(key=lambda item: (item["league"], -item["rating"], item["key"]))
    return out


def _team_lookup(team_rows):
    return {f"{row['league']}|{row['key']}": row for row in team_rows}


def _team_summary(team):
    return {
        "name": _team_label(team),
        "shortName": str(_dict(team).get("shortName") or ""),
        "abbreviation": str(_dict(team).get("abbreviation") or ""),
    }


def _model_probabilities(home_stats, away_stats):
    if not home_stats or not away_stats:
        return None
    # Small home-field edge plus team rating difference, mapped with a logistic curve.
    home_rating = _num(home_stats.get("rating")) or 1500.0
    away_rating = _num(away_stats.get("rating")) or 1500.0
    diff = (home_rating + 45.0) - away_rating
    home_prob = 1.0 / (1.0 + math.pow(10.0, -diff / 400.0))
    return {
        "modelHomeProbability": _round(home_prob, 5),
        "modelAwayProbability": _round(1.0 - home_prob, 5),
        "ratingDiff": _round(diff, 1),
    }


def enrichment_game(game, team_index):
    if not isinstance(game, dict):
        return None
    league = str(game.get("league") or "")
    home = _dict(game.get("homeTeam"))
    away = _dict(game.get("awayTeam"))
    home_stats = team_index.get(f"{league}|{_team_key(home)}")
    away_stats = team_index.get(f"{league}|{_team_key(away)}")
    market = _market_enrichment(game.get("market"))
    model = _model_probabilities(home_stats, away_stats)
    fair_home = None
    if market is not None:
        fair_home = _num(_dict(market.get("moneyline")).get("fair", {}).get("home"))
    model_edge = None
    if model is not None and fair_home is not None:
        model_edge = _round((model["modelHomeProbability"] - fair_home) * 100.0, 3)
    out = {
        "gameId": str(game.get("gameId") or ""),
        "league": league,
        "sport": str(game.get("sport") or ""),
        "leagueLabel": str(game.get("leagueLabel") or ""),
        "name": str(game.get("name") or ""),
        "startMs": game.get("startMs"),
        "status": str(game.get("status") or ""),
        "completed": bool(game.get("completed")),
        "homeTeam": _team_summary(home),
        "awayTeam": _team_summary(away),
        "market": market,
        "model": model,
        "modelEdgePct": model_edge,
    }
    score = _dict(game.get("score"))
    if score.get("home") is not None or score.get("away") is not None:
        out["score"] = {"home": score.get("home"), "away": score.get("away")}
    if home_stats is not None:
        out["homeStats"] = {key: home_stats.get(key) for key in ("games", "wins", "losses", "draws", "winPct", "avgMargin", "rating", "form")}
    if away_stats is not None:
        out["awayStats"] = {key: away_stats.get(key) for key in ("games", "wins", "losses", "draws", "winPct", "avgMargin", "rating", "form")}
    return out


def build_enrichment(snapshots, now_ms, games=None, teams=None, filters=None, limit=DEFAULT_ENRICHMENT_LIMIT):
    """Return enriched game models and team information for a snapshot set."""
    all_snapshots = [snapshot for snapshot in (snapshots or []) if isinstance(snapshot, dict)]
    team_rows = _build_team_stats(all_snapshots)
    team_index = _team_lookup(team_rows)
    selected_games = []
    for snapshot in all_snapshots:
        for game in snapshot.get("games") or []:
            if not isinstance(game, dict):
                continue
            selected_games.append(game)
    enriched = [enrichment_game(game, team_index) for game in selected_games]
    enriched = [item for item in enriched if item is not None]
    if games is not None:
        enriched = [item for item in enriched if item.get("gameId") in games]
    enriched.sort(key=lambda item: (_num(item.get("startMs")) or 0, str(item.get("gameId") or "")))
    cap = max(1, min(MAX_ENRICHMENT_LIMIT, int(limit or DEFAULT_ENRICHMENT_LIMIT)))
    total_matched = len(enriched)
    enriched = enriched[:cap]
    hold_values = []
    games_with_odds = 0
    model_edges = []
    for item in enriched:
        market = item.get("market")
        if market is not None:
            games_with_odds += 1
            hold = _num(market.get("holdPct"))
            if hold is not None:
                hold_values.append(hold)
        edge = _num(item.get("modelEdgePct"))
        if edge is not None:
            model_edges.append(edge)
    summary = {
        "leagues": sorted({item.get("league") for item in enriched if item.get("league")}),
        "games": len(enriched),
        "gamesWithOdds": games_with_odds,
        "gamesCompleted": sum(1 for item in enriched if item.get("completed")),
        "teams": len(teams) if isinstance(teams, list) else len(team_rows),
        "averageHoldPct": _round(sum(hold_values) / len(hold_values), 3) if hold_values else None,
        "averageModelEdgePct": _round(sum(model_edges) / len(model_edges), 3) if model_edges else None,
    }
    out_teams = teams if isinstance(teams, list) else team_rows
    return {
        "schema": ENRICHMENT_SCHEMA,
        "generatedAt": int(now_ms) if now_ms is not None else 0,
        "count": len(enriched),
        "totalMatched": total_matched,
        "filters": filters or {},
        "summary": summary,
        "teams": out_teams,
        "games": enriched,
    }
