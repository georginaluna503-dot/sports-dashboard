"""Compact browser snapshot and changed-odds tick helpers."""

import json

SNAPSHOT_SCHEMA = "sportsdataverse-snapshot-v1"
TICKS_SCHEMA = "sportsdataverse-ticks-v1"
MAX_TICKS_PER_GAME = 12
TICK_FIELDS = (
    "capturedAt",
    "homeMl",
    "awayMl",
    "drawMl",
    "spread",
    "spreadHomeOdds",
    "spreadAwayOdds",
    "total",
    "overOdds",
    "underOdds",
)


def _dict(value):
    return value if isinstance(value, dict) else {}


def compact_market(market):
    """Keep only the fields the browser and CLV scoring use."""
    if not isinstance(market, dict):
        return None
    ml = _dict(market.get("moneyline"))
    spread = _dict(market.get("spread"))
    total = _dict(market.get("total"))
    compact = {
        "provider": str(market.get("provider") or ""),
        "moneyline": {
            "home": ml.get("home"),
            "away": ml.get("away"),
            "draw": ml.get("draw"),
            "openHome": ml.get("openHome"),
            "openAway": ml.get("openAway"),
            "openDraw": ml.get("openDraw"),
        },
        "spread": {
            "line": spread.get("line"),
            "homeOdds": spread.get("homeOdds"),
            "awayOdds": spread.get("awayOdds"),
        },
        "total": {
            "line": total.get("line"),
            "overOdds": total.get("overOdds"),
            "underOdds": total.get("underOdds"),
        },
    }
    return compact


def market_signature(market):
    compact = compact_market(market)
    if compact is None:
        return ""
    return json.dumps(compact, sort_keys=True, separators=(",", ":"))


def tick_from_market(game_id, league, captured_at, market):
    compact = compact_market(market)
    if compact is None:
        return None
    return {
        "gameId": str(game_id),
        "league": str(league or ""),
        "capturedAt": int(captured_at),
        "market": compact,
    }


def tick_array(tick):
    """Pack one tick into a short numeric array for snapshot.json."""
    market = _dict(_dict(tick).get("market"))
    ml = _dict(market.get("moneyline"))
    spread = _dict(market.get("spread"))
    total = _dict(market.get("total"))
    return [
        int(_dict(tick).get("capturedAt") or 0),
        ml.get("home"),
        ml.get("away"),
        ml.get("draw"),
        spread.get("line"),
        spread.get("homeOdds"),
        spread.get("awayOdds"),
        total.get("line"),
        total.get("overOdds"),
        total.get("underOdds"),
    ]


def compact_team(team):
    team = _dict(team)
    out = {}
    for key in ("name", "shortName"):
        value = team.get(key)
        if value:
            out[key] = str(value)
    if team.get("abbreviation"):
        out["abbreviation"] = str(team["abbreviation"])
    return out


def compact_game(game):
    if not isinstance(game, dict):
        return None
    out = {
        "gameId": str(game.get("gameId") or ""),
        "sport": str(game.get("sport") or ""),
        "league": str(game.get("league") or ""),
        "leagueLabel": str(game.get("leagueLabel") or ""),
        "name": str(game.get("name") or ""),
        "startMs": game.get("startMs"),
        "status": str(game.get("status") or ""),
        "completed": bool(game.get("completed")),
        "homeTeam": compact_team(game.get("homeTeam")),
        "awayTeam": compact_team(game.get("awayTeam")),
        "capturedAt": game.get("capturedAt"),
    }
    score = _dict(game.get("score"))
    if score.get("home") is not None or score.get("away") is not None:
        out["score"] = {"home": score.get("home"), "away": score.get("away")}
    market = compact_market(game.get("market"))
    if market is not None:
        out["market"] = market
    if game.get("marketFrozen") is True:
        out["marketFrozen"] = True
    if game.get("marketCapturedAt") is not None:
        out["marketCapturedAt"] = game.get("marketCapturedAt")
    return out


def build_changed_ticks(snapshots, previous_games, captured_at):
    """Return one tick per game that has a new or changed market."""
    previous_index = {}
    for league, games in (previous_games or {}).items():
        for game in games or []:
            if isinstance(game, dict) and game.get("gameId"):
                previous_index[(str(league), str(game["gameId"]))] = game
    ticks = []
    for snapshot in snapshots or []:
        if not isinstance(snapshot, dict):
            continue
        league = str(snapshot.get("league") or "")
        for game in snapshot.get("games") or []:
            if not isinstance(game, dict) or not game.get("gameId"):
                continue
            market = game.get("market")
            if not isinstance(market, dict):
                continue
            previous = previous_index.get((league, str(game["gameId"])))
            previous_market = None
            if isinstance(previous, dict) and isinstance(previous.get("market"), dict):
                previous_market = previous.get("market")
            if previous_market is not None and market_signature(previous_market) == market_signature(market):
                continue
            tick = tick_from_market(
                game["gameId"],
                league,
                game.get("marketCapturedAt") or game.get("capturedAt") or captured_at,
                market,
            )
            if tick is not None:
                ticks.append(tick)
    return ticks


def _snapshot_meta(snapshot):
    games = snapshot.get("games") or []
    return {
        "league": snapshot.get("league"),
        "sport": snapshot.get("sport"),
        "label": snapshot.get("label"),
        "capturedAt": snapshot.get("capturedAt"),
        "gameCount": snapshot.get("gameCount", len(games)),
        "gamesWithOdds": sum(
            1 for game in games if isinstance(game, dict) and game.get("market")
        ),
    }


def build_snapshot(snapshots, ticks, now_ms):
    """Build the single compact payload loaded by the dashboard."""
    by_game = {}
    for tick in ticks or []:
        if not isinstance(tick, dict):
            continue
        game_id = str(tick.get("gameId") or "")
        if not game_id:
            continue
        by_game.setdefault(game_id, []).append(tick)
    for values in by_game.values():
        values.sort(key=lambda item: int(item.get("capturedAt") or 0))

    games = []
    tick_count = 0
    for snapshot in snapshots or []:
        if not isinstance(snapshot, dict):
            continue
        for raw_game in snapshot.get("games") or []:
            game = compact_game(raw_game)
            if game is None:
                continue
            trail = by_game.get(game["gameId"], [])[-MAX_TICKS_PER_GAME:]
            if trail:
                game["ticks"] = [tick_array(tick) for tick in trail]
                tick_count += len(trail)
            games.append(game)
    games.sort(key=lambda item: (item.get("startMs") or 0, item.get("gameId") or ""))
    return {
        "schema": SNAPSHOT_SCHEMA,
        "generatedAt": int(now_ms),
        "count": len(games),
        "totalMatched": len(games),
        "tickCount": tick_count,
        "tickFields": list(TICK_FIELDS),
        "snapshots": [_snapshot_meta(snapshot) for snapshot in snapshots or [] if isinstance(snapshot, dict)],
        "games": games,
    }
