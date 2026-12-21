"""Gather ESPN scoreboard data and odds into modeling rows.

Pure Python: callers pass an async fetch_json(url) function. The Worker entry
supplies one backed by Cloudflare fetch; tests supply fixtures.
"""

import math
import time
from datetime import datetime, timezone

import odds

DEFAULT_LEAGUES = [
    {"sport": "basketball", "league": "nba", "label": "NBA"},
    {"sport": "basketball", "league": "wnba", "label": "WNBA"},
    {"sport": "basketball", "league": "mens-college-basketball", "label": "NCAAB"},
    {"sport": "football", "league": "nfl", "label": "NFL"},
    {"sport": "football", "league": "college-football", "label": "NCAAF"},
    {"sport": "hockey", "league": "nhl", "label": "NHL"},
    {"sport": "baseball", "league": "mlb", "label": "MLB"},
    {"sport": "soccer", "league": "eng.1", "label": "EPL"},
    {"sport": "soccer", "league": "uefa.champions", "label": "UCL"},
]

ESPN_HEADERS = {
    "user-agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/131.0 Safari/537.36"
    ),
    "accept": "application/json, text/plain, */*",
}

ESPN_BASE_URLS = (
    "https://site.api.espn.com",
    "https://site.web.api.espn.com",
)
ROTATION_WINDOW_MS = 10 * 60 * 1000


class CollectorError(RuntimeError):
    pass


def parse_leagues(raw):
    if isinstance(raw, (list, tuple)):
        items = [str(item) for item in raw]
    elif isinstance(raw, str) and raw.strip():
        items = [part.strip() for part in raw.split(",") if part.strip()]
    else:
        return [dict(item) for item in DEFAULT_LEAGUES]

    out = []
    seen = set()
    for item in items:
        path_part, _, label_part = item.partition(":")
        if "/" not in path_part:
            continue
        sport, league = [part.strip() for part in path_part.split("/", 1)]
        if not sport or not league:
            continue
        key = f"{sport}/{league}"
        if key in seen:
            continue
        known = next(
            (
                entry
                for entry in DEFAULT_LEAGUES
                if entry["sport"] == sport and entry["league"] == league
            ),
            None,
        )
        label = label_part.strip() or (known["label"] if known else league.upper())
        out.append({"sport": sport, "league": league, "label": label})
        seen.add(key)
    return out or [dict(item) for item in DEFAULT_LEAGUES]


def select_leagues(leagues, now_ms, max_leagues):
    if not leagues:
        return []
    try:
        limit = int(max_leagues)
    except (TypeError, ValueError):
        limit = len(leagues)
    if limit <= 0 or limit >= len(leagues):
        return list(leagues)
    window = int(now_ms) // ROTATION_WINDOW_MS
    start = (window * limit) % len(leagues)
    return [leagues[(start + index) % len(leagues)] for index in range(limit)]


def base_urls(override=None):
    if isinstance(override, (list, tuple)) and override:
        return [str(item).strip().rstrip("/") for item in override if str(item).strip()]
    if isinstance(override, str) and override.strip():
        return [
            part.strip().rstrip("/")
            for part in override.split(",")
            if part.strip()
        ]
    return list(ESPN_BASE_URLS)


def scoreboard_urls(league_info, override=None):
    sport = league_info["sport"]
    league = league_info["league"]
    path = f"/apis/site/v2/sports/{sport}/{league}/scoreboard?limit=100"
    return [f"{base}{path}" for base in base_urls(override)]


def parse_iso_ms(value):
    if not isinstance(value, str) or not value.strip():
        return None
    text = value.strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return int(parsed.timestamp() * 1000)


def _number(value):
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
    result = float(value)
    if not math.isfinite(result):
        return None
    return result


def _line(value):
    if isinstance(value, str):
        text = value.strip()
        if text[:1] in ("o", "O", "u", "U"):
            text = text[1:]
        value = text
    return _number(value)


def _score(value):
    number = _number(value)
    if number is None:
        return None
    return int(number)


def _round_prob(value):
    return None if value is None else round(float(value), 6)


def _side_market(entry, market_key, side):
    market = entry.get(market_key)
    if not isinstance(market, dict):
        return {}
    node = market.get(side)
    if not isinstance(node, dict):
        return {}
    close = node.get("close") if isinstance(node.get("close"), dict) else {}
    open_node = node.get("open") if isinstance(node.get("open"), dict) else {}
    return {
        "closeOdds": odds.parse_american_odds(close.get("odds")),
        "openOdds": odds.parse_american_odds(open_node.get("odds")),
        "closeLine": _line(close.get("line")),
        "openLine": _line(open_node.get("line")),
    }


def _old_team_odds(entry, side, field):
    key = "homeTeamOdds" if side == "home" else "awayTeamOdds"
    node = entry.get(key)
    if not isinstance(node, dict):
        return None
    return odds.parse_american_odds(node.get(field))


def _old_draw_moneyline(entry):
    for key in ("drawOdds", "drawTeamOdds"):
        node = entry.get(key)
        if isinstance(node, dict):
            price = odds.parse_american_odds(
                node.get("moneyLine") or node.get("moneyline")
            )
            if price is not None:
                return price
    for key in ("drawMoneyLine", "drawMoneyline"):
        price = odds.parse_american_odds(entry.get(key))
        if price is not None:
            return price
    return None


def parse_market(entry):
    """Normalize one ESPN odds entry (new nested shape or old flat shape)."""
    if not isinstance(entry, dict):
        return None
    provider = entry.get("provider") if isinstance(entry.get("provider"), dict) else {}
    provider_name = (
        provider.get("name")
        or provider.get("displayName")
        or entry.get("providerName")
        or ""
    )
    details = entry.get("details") if isinstance(entry.get("details"), str) else ""

    home_ml = _side_market(entry, "moneyline", "home")
    away_ml = _side_market(entry, "moneyline", "away")
    draw_ml = _side_market(entry, "moneyline", "draw")
    home_money = home_ml.get("closeOdds")
    if home_money is None:
        home_money = _old_team_odds(entry, "home", "moneyLine")
    away_money = away_ml.get("closeOdds")
    if away_money is None:
        away_money = _old_team_odds(entry, "away", "moneyLine")
    draw_money = draw_ml.get("closeOdds")
    if draw_money is None:
        draw_money = _old_draw_moneyline(entry)
    home_money_open = home_ml.get("openOdds")
    away_money_open = away_ml.get("openOdds")
    draw_money_open = draw_ml.get("openOdds")

    home_spread = _side_market(entry, "pointSpread", "home")
    away_spread = _side_market(entry, "pointSpread", "away")
    spread = home_spread.get("closeLine")
    if spread is None:
        spread = _line(entry.get("spread"))
    spread_open = home_spread.get("openLine")
    home_spread_odds = home_spread.get("closeOdds")
    away_spread_odds = away_spread.get("closeOdds")
    if home_spread_odds is None:
        home_spread_odds = _old_team_odds(entry, "home", "spreadOdds")
    if away_spread_odds is None:
        away_spread_odds = _old_team_odds(entry, "away", "spreadOdds")
    home_spread_open_odds = home_spread.get("openOdds")
    away_spread_open_odds = away_spread.get("openOdds")

    over_total = _side_market(entry, "total", "over")
    under_total = _side_market(entry, "total", "under")
    total = over_total.get("closeLine")
    if total is None:
        total = under_total.get("closeLine")
    if total is None:
        total = _line(entry.get("overUnder"))
    total_open = over_total.get("openLine")
    if total_open is None:
        total_open = under_total.get("openLine")
    over_odds = over_total.get("closeOdds")
    under_odds = under_total.get("closeOdds")
    if over_odds is None:
        over_odds = odds.parse_american_odds(entry.get("overOdds"))
    if under_odds is None:
        under_odds = odds.parse_american_odds(entry.get("underOdds"))
    over_open_odds = over_total.get("openOdds")
    under_open_odds = under_total.get("openOdds")

    moneyline = {"home": home_money, "away": away_money, "draw": draw_money}
    spread_pair = {"home": home_spread_odds, "away": away_spread_odds}
    total_pair = {"over": over_odds, "under": under_odds}
    moneyline_implied = odds.implied_probabilities(moneyline)
    moneyline_novig = odds.no_vig_probabilities(moneyline) or {}
    spread_implied = odds.implied_probabilities(spread_pair)
    spread_novig = odds.no_vig_probabilities(spread_pair) or {}
    total_implied = odds.implied_probabilities(total_pair)
    total_novig = odds.no_vig_probabilities(total_pair) or {}

    if not any(
        value is not None
        for value in (
            home_money,
            away_money,
            draw_money,
            home_money_open,
            away_money_open,
            spread,
            spread_open,
            home_spread_odds,
            away_spread_odds,
            total,
            total_open,
            over_odds,
            under_odds,
        )
    ):
        return None

    return {
        "provider": provider_name,
        "details": details,
        "moneyline": {
            "home": home_money,
            "away": away_money,
            "draw": draw_money,
            "openHome": home_money_open,
            "openAway": away_money_open,
            "openDraw": draw_money_open,
        },
        "spread": {
            "line": spread,
            "homeOdds": home_spread_odds,
            "awayOdds": away_spread_odds,
            "openLine": spread_open,
            "openHomeOdds": home_spread_open_odds,
            "openAwayOdds": away_spread_open_odds,
        },
        "total": {
            "line": total,
            "overOdds": over_odds,
            "underOdds": under_odds,
            "openLine": total_open,
            "openOverOdds": over_open_odds,
            "openUnderOdds": under_open_odds,
        },
        "implied": {
            "home": _round_prob(moneyline_implied.get("home")),
            "away": _round_prob(moneyline_implied.get("away")),
            "draw": _round_prob(moneyline_implied.get("draw")),
            "spreadHome": _round_prob(spread_implied.get("home")),
            "spreadAway": _round_prob(spread_implied.get("away")),
            "over": _round_prob(total_implied.get("over")),
            "under": _round_prob(total_implied.get("under")),
        },
        "noVig": {
            "home": _round_prob(moneyline_novig.get("home")),
            "away": _round_prob(moneyline_novig.get("away")),
            "draw": _round_prob(moneyline_novig.get("draw")),
            "spreadHome": _round_prob(spread_novig.get("home")),
            "spreadAway": _round_prob(spread_novig.get("away")),
            "over": _round_prob(total_novig.get("over")),
            "under": _round_prob(total_novig.get("under")),
        },
    }


def _market_score(market):
    fields = (
        market["moneyline"]["home"],
        market["moneyline"]["away"],
        market["moneyline"]["draw"],
        market["spread"]["line"],
        market["spread"]["homeOdds"],
        market["spread"]["awayOdds"],
        market["total"]["line"],
        market["total"]["overOdds"],
        market["total"]["underOdds"],
    )
    return sum(1 for value in fields if value is not None)


def pick_market(raw_odds):
    if not isinstance(raw_odds, list):
        return None
    best = None
    best_score = -1
    for entry in raw_odds:
        if not isinstance(entry, dict):
            continue
        parsed = parse_market(entry)
        if parsed is None:
            continue
        score = _market_score(parsed)
        if score > best_score:
            best = parsed
            best_score = score
    return best


def _team(competitor):
    team = competitor.get("team") if isinstance(competitor.get("team"), dict) else {}
    records = competitor.get("records") if isinstance(competitor.get("records"), list) else []
    record = None
    for item in records:
        if isinstance(item, dict) and item.get("summary"):
            record = str(item["summary"])
            if item.get("type") == "total":
                break
    return {
        "id": str(team.get("id") or competitor.get("id") or ""),
        "name": team.get("displayName") or team.get("name") or "",
        "shortName": team.get("shortDisplayName") or team.get("name") or "",
        "abbreviation": team.get("abbreviation") or "",
        "record": record,
    }


def normalize_event(event, league_info, captured_at_ms):
    if not isinstance(event, dict):
        return None
    event_id = event.get("id")
    if event_id is None or str(event_id).strip() == "":
        return None
    competitions = event.get("competitions") if isinstance(event.get("competitions"), list) else []
    competition = competitions[0] if competitions and isinstance(competitions[0], dict) else {}
    competitors = competition.get("competitors") if isinstance(competition.get("competitors"), list) else []
    home = next(
        (
            item
            for item in competitors
            if isinstance(item, dict) and item.get("homeAway") == "home"
        ),
        None,
    )
    away = next(
        (
            item
            for item in competitors
            if isinstance(item, dict) and item.get("homeAway") == "away"
        ),
        None,
    )
    if home is None or away is None:
        return None

    status_obj = competition.get("status") or event.get("status") or {}
    if not isinstance(status_obj, dict):
        status_obj = {}
    type_obj = status_obj.get("type") if isinstance(status_obj.get("type"), dict) else {}
    state = str(type_obj.get("state") or "").lower()
    completed = bool(type_obj.get("completed"))
    if state not in ("pre", "in", "post"):
        state = "post" if completed else "pre"
    status_detail = (
        type_obj.get("shortDetail")
        or type_obj.get("detail")
        or type_obj.get("description")
        or ""
    )
    venue = competition.get("venue") if isinstance(competition.get("venue"), dict) else {}
    if not venue and isinstance(event.get("venue"), dict):
        venue = event["venue"]
    home_team = _team(home)
    away_team = _team(away)
    game_name = (
        event.get("shortName")
        or event.get("name")
        or f"{away_team['name']} at {home_team['name']}"
    )
    return {
        "gameId": f"espn:{event_id}",
        "source": "espn",
        "sport": league_info["sport"],
        "league": league_info["league"],
        "leagueLabel": league_info["label"],
        "name": str(game_name),
        "startMs": parse_iso_ms(event.get("date") or competition.get("date")),
        "status": state,
        "statusDetail": str(status_detail),
        "completed": completed,
        "neutralSite": bool(competition.get("neutralSite")),
        "venue": str(venue.get("fullName") or ""),
        "homeTeam": home_team,
        "awayTeam": away_team,
        "score": {"home": _score(home.get("score")), "away": _score(away.get("score"))},
        "market": pick_market(competition.get("odds")),
        "capturedAt": int(captured_at_ms),
    }


def normalize_scoreboard(payload, league_info, captured_at_ms):
    if not isinstance(payload, dict):
        return []
    events = payload.get("events")
    if not isinstance(events, list):
        return []
    games = []
    seen = set()
    for event in events:
        game = normalize_event(event, league_info, captured_at_ms)
        if game is None or game["gameId"] in seen:
            continue
        seen.add(game["gameId"])
        games.append(game)
    return games


def merge_snapshot_games(previous_games, new_games):
    """Keep the last pregame market as the closing line after a game starts.

    New snapshots replace old ones per game. When a game moves from ``pre`` to
    ``in`` or ``post``, the previous pregame market is kept and marked
    ``marketFrozen`` so downstream CLV uses a final pregame close instead of a
    live or post-game line. A pregame game with no odds keeps its earlier odds.
    """
    previous = {}
    for game in previous_games or []:
        if isinstance(game, dict) and game.get("gameId"):
            previous[str(game["gameId"])] = game
    merged = []
    for game in new_games or []:
        if not isinstance(game, dict):
            continue
        old = previous.get(str(game.get("gameId") or ""))
        if old is None:
            merged.append(game)
            continue
        copy = dict(game)
        old_market = old.get("market") if isinstance(old.get("market"), dict) else None
        new_market = copy.get("market") if isinstance(copy.get("market"), dict) else None
        old_status = str(old.get("status") or "").lower()
        new_status = str(copy.get("status") or "").lower()
        if new_status == "pre":
            copy["market"] = new_market if new_market is not None else old_market
            copy["marketFrozen"] = False
        elif (old_status == "pre" or old.get("marketFrozen") is True) and old_market is not None:
            copy["market"] = old_market
            copy["marketFrozen"] = True
            copy["marketCapturedAt"] = old.get("marketCapturedAt") or old.get("capturedAt")
        else:
            copy["market"] = new_market if new_market is not None else old_market
            copy["marketFrozen"] = False
            if copy["market"] is None:
                copy.pop("market", None)
        merged.append(copy)
    return merged


async def collect_league(league_info, fetch_json, base_override=None, captured_at_ms=None):
    captured = (
        int(captured_at_ms)
        if captured_at_ms is not None
        else int(time.time() * 1000)
    )
    errors = []
    for url in scoreboard_urls(league_info, base_override):
        try:
            payload = await fetch_json(url)
            if not isinstance(payload, dict):
                raise ValueError("response is not a JSON object")
            if not isinstance(payload.get("events"), list):
                raise ValueError("response has no events list")
            return normalize_scoreboard(payload, league_info, captured), url
        except Exception as exc:
            errors.append(f"{url}: {exc}")
    raise CollectorError("; ".join(errors))
