"""HTTP routing and collection logic for the sportsdataverse-py Worker."""

import hmac
import math
import time
from urllib.parse import parse_qs

import collector
import enrichment
import odds
import snapshot as snapshot_builder
import storage

VERSION = "1.2.0"
SERVICE_NAME = "sportsdataverse-py"
DEFAULT_MAX_LEAGUES_PER_RUN = 3
DEFAULT_MODELING_LIMIT = 500
MAX_MODELING_LIMIT = 5000
DEFAULT_SNAPSHOT_CACHE_TTL_SECONDS = 30
# Module-level snapshot cache shared by the warm Cloudflare Worker isolate.
# Repeat cold loads inside the TTL skip D1 reads and payload rebuilds; collect
# and clear invalidate it.
_SNAPSHOT_CACHE = {"key": None, "expiresAt": 0.0, "payload": None}


def _snapshot_cache_ttl(env):
    return _int_env(
        env_get(env, "SNAPSHOT_CACHE_TTL_SECONDS"),
        DEFAULT_SNAPSHOT_CACHE_TTL_SECONDS,
        0,
        300,
    )


def _snapshot_cache_key(env):
    db = storage.get_db(env)
    memory_sig = None
    if db is None:
        memory = storage.memory_store()
        memory_sig = (
            len(memory.get("snapshots") or {}),
            len(memory.get("ticks") or []),
            len(memory.get("runs") or []),
        )
    return (id(env), id(db) if db is not None else None, storage.storage_kind(env), memory_sig)


def invalidate_snapshot_cache():
    _SNAPSHOT_CACHE["key"] = None
    _SNAPSHOT_CACHE["expiresAt"] = 0.0
    _SNAPSHOT_CACHE["payload"] = None


def _remember_snapshot(key, ttl, payload):
    _SNAPSHOT_CACHE["key"] = key
    _SNAPSHOT_CACHE["expiresAt"] = time.monotonic() + ttl
    _SNAPSHOT_CACHE["payload"] = payload


def env_get(env, name, default=None):
    return storage.env_get(env, name, default)


def _int_env(value, default, minimum, maximum):
    if value is None or value == "" or isinstance(value, bool):
        return default
    try:
        number = int(float(value))
    except (TypeError, ValueError):
        return default
    return max(minimum, min(maximum, number))


def cors_headers():
    return {
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "GET, POST, OPTIONS",
        "access-control-allow-headers": "content-type, accept, x-collector-token",
    }


def upstream_headers():
    return dict(collector.ESPN_HEADERS)


def _header(headers, name):
    if headers is None:
        return None
    if isinstance(headers, dict):
        for key, value in headers.items():
            if str(key).lower() == name.lower():
                return value
        return None
    getter = getattr(headers, "get", None)
    if callable(getter):
        try:
            return getter(name)
        except Exception:
            return None
    return None


def _token_matches(supplied, configured):
    if supplied is None:
        return False
    return hmac.compare_digest(
        str(supplied).encode("utf-8"), str(configured).encode("utf-8")
    )


def _collector_auth_error(env, headers):
    configured = env_get(env, "COLLECTOR_TOKEN")
    if not configured:
        return 503, {"error": "COLLECTOR_TOKEN is not configured"}
    supplied = _header(headers, "x-collector-token")
    if not _token_matches(supplied, configured):
        return 401, {"error": "Unauthorized"}
    return None


def _query_value(query, name, default=None):
    values = query.get(name) if isinstance(query, dict) else None
    if not values:
        return default
    return values[0]


def _parse_query(query_string):
    text = query_string or ""
    if text.startswith("?"):
        text = text[1:]
    return parse_qs(text, keep_blank_values=False)


def _config(env):
    leagues = collector.parse_leagues(env_get(env, "ESPN_LEAGUES"))
    max_leagues = _int_env(
        env_get(env, "ESPN_MAX_LEAGUES_PER_RUN"),
        DEFAULT_MAX_LEAGUES_PER_RUN,
        1,
        20,
    )
    base_override = env_get(env, "ESPN_SITE_BASE_URL")
    return {
        "leagues": leagues,
        "maxLeaguesPerRun": max_leagues,
        "baseUrls": collector.base_urls(base_override),
    }


def _snapshot_meta(snapshot):
    games = snapshot.get("games") or []
    with_odds = sum(1 for game in games if isinstance(game, dict) and game.get("market"))
    meta = {
        "league": snapshot.get("league"),
        "sport": snapshot.get("sport"),
        "label": snapshot.get("label"),
        "capturedAt": snapshot.get("capturedAt"),
        "gameCount": snapshot.get("gameCount", len(games)),
        "gamesWithOdds": with_odds,
    }
    return meta


async def collect_all(env, fetch_json, now_ms=None):
    config = _config(env)
    started = int(now_ms) if now_ms is not None else int(time.time() * 1000)
    selected = collector.select_leagues(
        config["leagues"], started, config["maxLeaguesPerRun"]
    )
    selected_names = [league_info["league"] for league_info in selected]
    try:
        existing = await storage.load_snapshots(env, leagues=selected_names)
    except Exception:
        existing = []
    previous_games = {
        str(snapshot.get("league")): snapshot.get("games") or []
        for snapshot in existing
        if isinstance(snapshot, dict)
    }
    snapshots = []
    errors = []
    for league_info in selected:
        try:
            games, _url = await collector.collect_league(
                league_info,
                fetch_json,
                base_override=config["baseUrls"],
                captured_at_ms=started,
            )
            games = collector.merge_snapshot_games(
                previous_games.get(league_info["league"], []), games
            )
            snapshots.append(
                {
                    "league": league_info["league"],
                    "sport": league_info["sport"],
                    "label": league_info["label"],
                    "capturedAt": started,
                    "gameCount": len(games),
                    "games": games,
                }
            )
        except Exception as exc:
            errors.append(
                f"{league_info['sport']}/{league_info['league']}: {exc}"
            )

    finished = started if now_ms is not None else int(time.time() * 1000)
    run = {
        "startedAt": started,
        "finishedAt": max(started, finished),
        "leaguesOk": len(snapshots),
        "leaguesFailed": len(errors),
        "gameCount": sum(snapshot["gameCount"] for snapshot in snapshots),
        "errors": errors,
        "ok": len(errors) == 0,
    }
    storage_used = storage.storage_kind(env)
    storage_error = None
    try:
        storage_used = await storage.save_snapshots(env, snapshots, run, existing=existing)
    except Exception as exc:
        storage_error = str(exc)
        storage.memory_save(snapshots, run)
        storage_used = "memory-fallback"

    changed_ticks = snapshot_builder.build_changed_ticks(
        snapshots, previous_games, started
    )
    if changed_ticks:
        try:
            await storage.save_odds_ticks(env, changed_ticks, captured_at=started)
        except Exception as exc:
            storage.memory_append_ticks(changed_ticks, started)
            storage_error = storage_error or str(exc)

    summary = {
        "ok": run["ok"],
        "startedAt": run["startedAt"],
        "finishedAt": run["finishedAt"],
        "storage": storage_used,
        "leaguesSelected": [
            f"{league['sport']}/{league['league']}" for league in selected
        ],
        "leaguesOk": run["leaguesOk"],
        "leaguesFailed": run["leaguesFailed"],
        "gameCount": run["gameCount"],
        "gamesWithOdds": sum(
            1
            for snapshot in snapshots
            for game in snapshot["games"]
            if game.get("market")
        ),
        "snapshots": [_snapshot_meta(snapshot) for snapshot in snapshots],
        "ticksAppended": len(changed_ticks),
        "errors": errors,
    }
    if storage_error:
        summary["storageError"] = storage_error
    invalidate_snapshot_cache()
    return summary


async def health_payload(env, now_ms=None):
    config = _config(env)
    storage_error = None
    snapshots = []
    last_run = None
    try:
        snapshots = await storage.load_snapshots(env)
        last_run = await storage.load_last_run(env)
    except Exception as exc:
        storage_error = str(exc)
    payload = {
        "ok": True,
        "service": env_get(env, "SERVICE_NAME") or SERVICE_NAME,
        "version": VERSION,
        "schema": "sportsdataverse-health-v1",
        "time": int(now_ms) if now_ms is not None else int(time.time() * 1000),
        "storage": storage.storage_kind(env),
        "fallbackConfigured": storage.get_fallback_db(env) is not None,
        "collectorTokenConfigured": bool(env_get(env, "COLLECTOR_TOKEN")),
        "sources": {
            "espn": {
                "leagues": [
                    f"{league['sport']}/{league['league']}"
                    for league in config["leagues"]
                ],
                "maxLeaguesPerRun": config["maxLeaguesPerRun"],
                "siteBaseUrls": config["baseUrls"],
            }
        },
        "snapshot": {
            "path": "/snapshot.json",
            "schema": snapshot_builder.SNAPSHOT_SCHEMA,
        },
        "enrichment": {
            "path": "/v1/enrichment",
            "schema": enrichment.ENRICHMENT_SCHEMA,
            "worker": "python",
        },
        "snapshots": [_snapshot_meta(snapshot) for snapshot in snapshots],
        "lastRun": last_run,
    }
    if storage_error:
        payload["storageError"] = storage_error
    return payload


def _probability(value, name):
    if value is None or isinstance(value, bool):
        raise ValueError(f"{name} must be a number between 0 and 1")
    try:
        number = float(value)
    except (TypeError, ValueError):
        raise ValueError(f"{name} must be a number between 0 and 1")
    if not math.isfinite(number) or number < 0.0 or number > 1.0:
        raise ValueError(f"{name} must be between 0 and 1")
    return number


def compute_direct_edge(payload):
    probability = _probability(
        payload.get("modelProbability", payload.get("probability")),
        "modelProbability",
    )
    american = payload.get("americanOdds", payload.get("odds"))
    if american is None:
        raise ValueError("americanOdds is required")
    price = odds.parse_american_odds(american)
    if price is None:
        raise ValueError("americanOdds must be an integer with abs(value) >= 100")
    opposite = payload.get("oppositeOdds", payload.get("otherOdds"))
    others = [opposite] if opposite is not None else []
    fair, no_vig_used = odds.fair_probability_for_side(price, others)
    result = odds.calculate_edge(
        probability, price, fair_probability=fair, no_vig_used=no_vig_used
    )
    result.update(
        {
            "schema": "sportsdataverse-edge-v1",
            "mode": "direct",
            "market": "direct",
            "side": None,
            "line": None,
        }
    )
    return result


def _market_line(market, market_name, side):
    market_name = (market_name or "moneyline").lower()
    if market_name == "moneyline":
        node = market.get("moneyline") or {}
        sides = {
            "home": node.get("home"),
            "away": node.get("away"),
            "draw": node.get("draw"),
        }
        if side not in sides:
            raise ValueError("side must be home, away, or draw for moneyline")
        price = sides.get(side)
        if price is None:
            raise ValueError(f"No stored moneyline for side '{side}'")
        others = [value for key, value in sides.items() if key != side and value is not None]
        return price, others, None, "moneyline"
    if market_name == "spread":
        node = market.get("spread") or {}
        sides = {"home": node.get("homeOdds"), "away": node.get("awayOdds")}
        if side not in sides:
            raise ValueError("side must be home or away for spread")
        price = sides.get(side)
        if price is None:
            raise ValueError(f"No stored spread price for side '{side}'")
        others = [value for key, value in sides.items() if key != side and value is not None]
        line = node.get("line")
        if isinstance(line, (int, float)) and side == "away":
            line = -line
        return price, others, line, "spread"
    if market_name == "total":
        node = market.get("total") or {}
        sides = {"over": node.get("overOdds"), "under": node.get("underOdds")}
        if side not in sides:
            raise ValueError("side must be over or under for total")
        price = sides.get(side)
        if price is None:
            raise ValueError(f"No stored total price for side '{side}'")
        others = [value for key, value in sides.items() if key != side and value is not None]
        return price, others, node.get("line"), "total"
    raise ValueError("market must be moneyline, spread, or total")


def compute_game_edge(payload, snapshots):
    game_id = payload.get("gameId")
    if not game_id or not str(game_id).strip():
        raise ValueError("gameId is required")
    side = str(payload.get("side") or "").strip().lower()
    if not side:
        raise ValueError("side is required")
    market_name = str(payload.get("market") or "moneyline").strip().lower()
    probability = _probability(
        payload.get("modelProbability", payload.get("probability")),
        "modelProbability",
    )
    league_filter = payload.get("league")
    found_game = None
    found_snapshot = None
    for snapshot in snapshots:
        if league_filter and str(snapshot.get("league", "")).lower() != str(league_filter).lower():
            continue
        for game in snapshot.get("games") or []:
            if isinstance(game, dict) and str(game.get("gameId")) == str(game_id):
                found_game = game
                found_snapshot = snapshot
                break
        if found_game is not None:
            break
    if found_game is None:
        raise LookupError(f"Game '{game_id}' was not found in stored snapshots")
    market = found_game.get("market")
    if not isinstance(market, dict):
        raise ValueError(f"Game '{game_id}' has no stored market odds")
    price, others, line, market_name = _market_line(market, market_name, side)
    fair, no_vig_used = odds.fair_probability_for_side(price, others)
    result = odds.calculate_edge(
        probability, price, fair_probability=fair, no_vig_used=no_vig_used
    )
    result.update(
        {
            "schema": "sportsdataverse-edge-v1",
            "mode": "game",
            "market": market_name,
            "side": side,
            "gameId": found_game.get("gameId"),
            "league": found_snapshot.get("league"),
            "sport": found_snapshot.get("sport"),
            "line": line,
            "gameLabel": found_game.get("name"),
        }
    )
    return result


async def modeling_data(env, query, now_ms=None):
    league = _query_value(query, "league")
    sport = _query_value(query, "sport")
    status = _query_value(query, "status")
    game_id = _query_value(query, "gameId")
    snapshots = await storage.load_snapshots(
        env,
        leagues=[league] if league else None,
        sport=sport,
    )
    limit = _int_env(
        _query_value(query, "limit"),
        _int_env(
            env_get(env, "MODELING_DATA_LIMIT"),
            DEFAULT_MODELING_LIMIT,
            1,
            MAX_MODELING_LIMIT,
        ),
        1,
        MAX_MODELING_LIMIT,
    )

    matched = []
    meta = []
    for snapshot in snapshots:
        if league and str(snapshot.get("league", "")).lower() != league.lower():
            continue
        if sport and str(snapshot.get("sport", "")).lower() != sport.lower():
            continue
        meta.append(_snapshot_meta(snapshot))
        for game in snapshot.get("games") or []:
            if not isinstance(game, dict):
                continue
            if status and str(game.get("status", "")).lower() != status.lower():
                continue
            if game_id and str(game.get("gameId")) != game_id:
                continue
            matched.append(game)

    matched.sort(key=lambda item: (item.get("startMs") or 0, str(item.get("gameId") or "")))
    games = matched[:limit]
    return {
        "schema": "sportsdataverse-modeling-data-v1",
        "generatedAt": int(now_ms) if now_ms is not None else int(time.time() * 1000),
        "count": len(games),
        "totalMatched": len(matched),
        "filters": {
            "league": league,
            "sport": sport,
            "status": status,
            "gameId": game_id,
            "limit": limit,
        },
        "snapshots": meta,
        "games": games,
    }


async def enrichment_data(env, query, now_ms=None):
    league = _query_value(query, "league")
    sport = _query_value(query, "sport")
    status = _query_value(query, "status")
    game_id = _query_value(query, "gameId")
    limit = _int_env(
        _query_value(query, "limit"),
        _int_env(
            env_get(env, "ENRICHMENT_LIMIT"),
            enrichment.DEFAULT_ENRICHMENT_LIMIT,
            1,
            enrichment.MAX_ENRICHMENT_LIMIT,
        ),
        1,
        enrichment.MAX_ENRICHMENT_LIMIT,
    )
    snapshots = await storage.load_snapshots(
        env,
        leagues=[league] if league else None,
        sport=sport,
    )
    filtered = []
    for snapshot in snapshots:
        if not isinstance(snapshot, dict):
            continue
        if league and str(snapshot.get("league", "")).lower() != league.lower():
            continue
        if sport and str(snapshot.get("sport", "")).lower() != sport.lower():
            continue
        games = []
        for game in snapshot.get("games") or []:
            if not isinstance(game, dict):
                continue
            if status and str(game.get("status", "")).lower() != status.lower():
                continue
            if game_id and str(game.get("gameId")) != game_id:
                continue
            games.append(game)
        filtered.append({**snapshot, "games": games})
    generated = int(now_ms) if now_ms is not None else int(time.time() * 1000)
    return enrichment.build_enrichment(
        filtered,
        generated,
        filters={
            "league": league,
            "sport": sport,
            "status": status,
            "gameId": game_id,
            "limit": limit,
        },
        limit=limit,
    )


async def snapshot_data(env, fetch_json=None, now_ms=None):
    ttl = _snapshot_cache_ttl(env)
    use_cache = now_ms is None and ttl > 0
    cache_key = _snapshot_cache_key(env) if use_cache else None
    if (
        use_cache
        and _SNAPSHOT_CACHE["key"] == cache_key
        and _SNAPSHOT_CACHE["payload"] is not None
        and time.monotonic() < _SNAPSHOT_CACHE["expiresAt"]
    ):
        return _SNAPSHOT_CACHE["payload"]
    snapshots = await storage.load_snapshots(env)
    ticks = await storage.load_ticks(env)
    generated = int(now_ms) if now_ms is not None else int(time.time() * 1000)
    payload = snapshot_builder.build_snapshot(snapshots, ticks, generated)
    if use_cache:
        _remember_snapshot(cache_key, ttl, payload)
    return payload


async def ticks_data(env, query, now_ms=None):
    game_id = _query_value(query, "gameId")
    league = _query_value(query, "league")
    limit = _int_env(_query_value(query, "limit"), 500, 1, 5000)
    ticks = await storage.load_ticks(
        env, game_id=game_id, league=league, limit=limit
    )
    return {
        "schema": snapshot_builder.TICKS_SCHEMA,
        "generatedAt": int(now_ms) if now_ms is not None else int(time.time() * 1000),
        "count": len(ticks),
        "filters": {"gameId": game_id, "league": league, "limit": limit},
        "ticks": ticks,
    }


async def route(method, path, query_string, headers, body, env, fetch_json, now_ms=None):
    verb = str(method or "GET").upper()
    clean_path = (path or "/").rstrip("/") or "/"
    query = _parse_query(query_string)

    if verb == "OPTIONS":
        return 204, None

    if clean_path in ("/", "/v1/health"):
        if verb != "GET":
            return 405, {"error": "Method not allowed"}
        return 200, await health_payload(env, now_ms=now_ms)

    if clean_path == "/v1/modeling-data":
        if verb != "GET":
            return 405, {"error": "Method not allowed"}
        return 200, await modeling_data(env, query, now_ms=now_ms)

    if clean_path in ("/snapshot.json", "/v1/snapshot.json", "/api/snapshot"):
        if verb != "GET":
            return 405, {"error": "Method not allowed"}
        return 200, await snapshot_data(env, fetch_json=fetch_json, now_ms=now_ms)

    if clean_path == "/v1/enrichment":
        if verb != "GET":
            return 405, {"error": "Method not allowed"}
        return 200, await enrichment_data(env, query, now_ms=now_ms)

    if clean_path == "/v1/ticks":
        if verb != "GET":
            return 405, {"error": "Method not allowed"}
        return 200, await ticks_data(env, query, now_ms=now_ms)

    if clean_path == "/v1/edge":
        payload = None
        if verb == "GET":
            payload = {}
            for source_key, target_key in (
                ("modelProbability", "modelProbability"),
                ("probability", "modelProbability"),
                ("americanOdds", "americanOdds"),
                ("odds", "americanOdds"),
                ("oppositeOdds", "oppositeOdds"),
                ("gameId", "gameId"),
                ("side", "side"),
                ("market", "market"),
                ("league", "league"),
            ):
                value = _query_value(query, source_key)
                if value is not None and target_key not in payload:
                    payload[target_key] = value
        elif verb == "POST":
            if not isinstance(body, dict):
                return 400, {"error": "Invalid JSON body"}
            payload = body
        else:
            return 405, {"error": "Method not allowed"}

        try:
            if payload.get("gameId"):
                league_filter = payload.get("league")
                snapshots = await storage.load_snapshots(
                    env, leagues=[league_filter] if league_filter else None
                )
                result = compute_game_edge(payload, snapshots)
            else:
                result = compute_direct_edge(payload)
        except LookupError as exc:
            return 404, {"error": str(exc)}
        except ValueError as exc:
            return 400, {"error": str(exc)}
        return 200, result

    if clean_path == "/v1/collect":
        if verb != "POST":
            return 405, {"error": "Method not allowed"}
        auth_error = _collector_auth_error(env, headers)
        if auth_error:
            return auth_error
        summary = await collect_all(env, fetch_json, now_ms=now_ms)
        return 200, summary

    if clean_path == "/v1/clear":
        if verb != "POST":
            return 405, {"error": "Method not allowed"}
        auth_error = _collector_auth_error(env, headers)
        if auth_error:
            return auth_error
        cleared = await storage.clear_all(env)
        invalidate_snapshot_cache()
        return 200, {
            "ok": True,
            "cleared": True,
            "snapshots": cleared["snapshots"],
            "runs": cleared["runs"],
        }

    return 404, {"error": "Not found"}
