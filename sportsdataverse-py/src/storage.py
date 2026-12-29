"""D1/SQLite persistence with failover and an in-memory fallback for tests.

Row-usage reductions:
- Reads filter by league/sport in SQL when the caller knows them.
- Unchanged snapshots (same games, ignoring per-run capturedAt) are not written.
- Snapshot and run writes share one D1 batch when the binding supports it.
- Schema statements run once per binding object.
- DB_FALLBACK is used only when the primary binding fails, so normal runs do
  not pay for double reads or double writes.
"""

import json

_MEMORY = {"snapshots": {}, "runs": [], "ticks": []}
_RUN_LIMIT = 50
_TICK_BATCH_LIMIT = 500
_TICK_LIMIT = 5000
_TICK_RETENTION_MS = 14 * 24 * 60 * 60 * 1000
_SCHEMA_READY = set()

SCHEMA_STATEMENTS = (
    "CREATE TABLE IF NOT EXISTS sdv_model_snapshots ("
    "league TEXT PRIMARY KEY, sport TEXT NOT NULL, "
    "league_label TEXT NOT NULL DEFAULT '', captured_at INTEGER NOT NULL, "
    "game_count INTEGER NOT NULL DEFAULT 0, payload_json TEXT NOT NULL)",
    "CREATE TABLE IF NOT EXISTS sdv_collector_runs ("
    "id INTEGER PRIMARY KEY AUTOINCREMENT, started_at INTEGER NOT NULL, "
    "finished_at INTEGER NOT NULL, leagues_ok INTEGER NOT NULL DEFAULT 0, "
    "leagues_failed INTEGER NOT NULL DEFAULT 0, game_count INTEGER NOT NULL DEFAULT 0, "
    "errors TEXT NOT NULL DEFAULT '[]', ok INTEGER NOT NULL DEFAULT 0)",
    "CREATE TABLE IF NOT EXISTS sdv_odds_tick_batches ("
    "captured_at INTEGER PRIMARY KEY, tick_count INTEGER NOT NULL DEFAULT 0, "
    "payload_json TEXT NOT NULL)",
    "CREATE INDEX IF NOT EXISTS idx_sdv_tick_batches_captured "
    "ON sdv_odds_tick_batches(captured_at)",
)


def reset_memory():
    _MEMORY["snapshots"] = {}
    _MEMORY["runs"] = []
    _MEMORY["ticks"] = []


def reset_schema_cache():
    _SCHEMA_READY.clear()


def memory_store():
    return _MEMORY


def env_get(env, name, default=None):
    if env is None:
        return default
    if isinstance(env, dict):
        return env.get(name, default)
    try:
        return getattr(env, name, default)
    except Exception:
        return default


def get_db(env):
    try:
        binding = env_get(env, "DB")
    except Exception:
        return None
    return binding or None


def get_fallback_db(env):
    try:
        binding = env_get(env, "DB_FALLBACK")
    except Exception:
        return None
    if binding is None or binding is get_db(env):
        return None
    return binding or None


def storage_kind(env):
    db = get_db(env)
    if db is None:
        return "memory"
    kind = getattr(db, "kind", None)
    return str(kind) if isinstance(kind, str) and kind else "d1"


def to_plain(value):
    if value is None or isinstance(value, (str, int, float, bool)):
        return value
    to_py = getattr(value, "to_py", None)
    if callable(to_py):
        try:
            return to_plain(to_py())
        except Exception:
            pass
    if isinstance(value, dict):
        return {str(key): to_plain(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [to_plain(item) for item in value]
    try:
        return {str(key): to_plain(item) for key, item in dict(value).items()}
    except Exception:
        return value


def rows_from_result(result):
    plain = to_plain(result)
    if isinstance(plain, dict):
        rows = plain.get("results", [])
    elif isinstance(plain, list):
        rows = plain
    else:
        rows = to_plain(getattr(result, "results", []))
    return rows if isinstance(rows, list) else []


def memory_save(snapshots, run):
    for snapshot in snapshots:
        _MEMORY["snapshots"][snapshot["league"]] = snapshot
    if run is not None:
        _MEMORY["runs"].insert(0, run)
        del _MEMORY["runs"][_RUN_LIMIT:]


def memory_append_ticks(ticks, captured_at=None):
    ticks = [tick for tick in (ticks or []) if isinstance(tick, dict)]
    if not ticks:
        return
    stamp = int(captured_at if captured_at is not None else ticks[0].get("capturedAt") or 0)
    _MEMORY["ticks"] = [batch for batch in _MEMORY["ticks"] if int(batch.get("capturedAt") or 0) != stamp]
    _MEMORY["ticks"].insert(0, {"capturedAt": stamp, "ticks": ticks})
    del _MEMORY["ticks"][_TICK_BATCH_LIMIT:]


def _snapshot_row(snapshot):
    payload = json.dumps({"games": snapshot.get("games", [])}, separators=(",", ":"))
    return {
        "league": str(snapshot["league"]),
        "sport": str(snapshot["sport"]),
        "label": str(snapshot.get("label") or snapshot["league"]),
        "capturedAt": int(snapshot["capturedAt"]),
        "gameCount": int(snapshot.get("gameCount", len(snapshot.get("games", [])))),
        "payload": payload,
    }


def _games_fingerprint(games):
    cleaned = []
    for game in games or []:
        if isinstance(game, dict):
            cleaned.append({key: value for key, value in game.items() if key != "capturedAt"})
        else:
            cleaned.append(game)
    return json.dumps(cleaned, sort_keys=True, separators=(",", ":"), default=str)


def _snapshot_unchanged(snapshot, existing):
    if not isinstance(existing, dict):
        return False
    if str(existing.get("sport") or "") != str(snapshot.get("sport") or ""):
        return False
    if str(existing.get("label") or "") != str(snapshot.get("label") or snapshot.get("league") or ""):
        return False
    old_games = existing.get("games") or []
    new_games = snapshot.get("games") or []
    if len(old_games) != len(new_games):
        return False
    return _games_fingerprint(old_games) == _games_fingerprint(new_games)


async def ensure_schema(db):
    key = id(db)
    if key in _SCHEMA_READY:
        return
    for statement in SCHEMA_STATEMENTS:
        await db.prepare(statement).run()
    _SCHEMA_READY.add(key)


def _bind_statement(db, sql, params):
    statement = db.prepare(sql)
    binder = getattr(statement, "bind", None)
    return binder(*params) if callable(binder) else statement


def _save_statements(db, snapshots, run):
    statements = []
    for snapshot in snapshots:
        row = _snapshot_row(snapshot)
        statements.append(
            _bind_statement(
                db,
                "INSERT INTO sdv_model_snapshots "
                "(league, sport, league_label, captured_at, game_count, payload_json) "
                "VALUES (?, ?, ?, ?, ?, ?) "
                "ON CONFLICT(league) DO UPDATE SET "
                "sport = excluded.sport, league_label = excluded.league_label, "
                "captured_at = excluded.captured_at, game_count = excluded.game_count, "
                "payload_json = excluded.payload_json",
                (
                    row["league"],
                    row["sport"],
                    row["label"],
                    row["capturedAt"],
                    row["gameCount"],
                    row["payload"],
                ),
            )
        )
    if run is not None:
        statements.append(
            _bind_statement(
                db,
                "INSERT INTO sdv_collector_runs "
                "(started_at, finished_at, leagues_ok, leagues_failed, game_count, errors, ok) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)",
                (
                    int(run["startedAt"]),
                    int(run["finishedAt"]),
                    int(run["leaguesOk"]),
                    int(run["leaguesFailed"]),
                    int(run["gameCount"]),
                    json.dumps(run.get("errors", []), separators=(",", ":")),
                    1 if run.get("ok") else 0,
                ),
            )
        )
    return statements


async def _write_db(db, snapshots, run):
    await ensure_schema(db)
    statements = _save_statements(db, snapshots, run)
    if not statements:
        return
    batch = getattr(db, "batch", None)
    if callable(batch):
        await batch(statements)
        return
    for statement in statements:
        await statement.run()


async def save_snapshots(env, snapshots, run, existing=None):
    snapshots = list(snapshots or [])
    db = get_db(env)
    if db is None:
        memory_save(snapshots, run)
        return "memory"
    league_names = [str(item.get("league")) for item in snapshots if isinstance(item, dict)]
    if existing is None:
        try:
            existing_rows = await load_snapshots_from_db(db, leagues=league_names)
        except Exception:
            existing_rows = []
    else:
        existing_rows = existing
    existing_map = {}
    for row in existing_rows or []:
        if isinstance(row, dict) and row.get("league"):
            existing_map[str(row["league"])] = row
    changed = [
        snapshot for snapshot in snapshots
        if isinstance(snapshot, dict) and not _snapshot_unchanged(snapshot, existing_map.get(str(snapshot.get("league"))))
    ]
    try:
        await _write_db(db, changed, run)
        return storage_kind(env)
    except Exception as primary_error:
        fallback_db = get_fallback_db(env)
        if fallback_db is None:
            raise
        try:
            await _write_db(fallback_db, changed, run)
            return "d1-fallback"
        except Exception:
            raise primary_error


def _run_from_row(row):
    errors = row.get("errors") or "[]"
    try:
        parsed_errors = json.loads(errors) if isinstance(errors, str) else list(errors)
    except Exception:
        parsed_errors = [str(errors)] if errors else []
    return {
        "id": row.get("id"),
        "startedAt": row.get("started_at"),
        "finishedAt": row.get("finished_at"),
        "leaguesOk": row.get("leagues_ok", 0),
        "leaguesFailed": row.get("leagues_failed", 0),
        "gameCount": row.get("game_count", 0),
        "errors": parsed_errors,
        "ok": bool(row.get("ok")),
    }


def _snapshot_from_row(row):
    try:
        payload = json.loads(row.get("payload_json") or "{}")
    except Exception:
        payload = {}
    games = payload.get("games") if isinstance(payload, dict) else []
    if not isinstance(games, list):
        games = []
    return {
        "league": str(row.get("league") or ""),
        "sport": str(row.get("sport") or ""),
        "label": str(row.get("league_label") or row.get("league") or ""),
        "capturedAt": int(row.get("captured_at") or 0),
        "gameCount": int(row.get("game_count") or len(games)),
        "games": games,
    }


async def load_snapshots_from_db(db, leagues=None, sport=None):
    await ensure_schema(db)
    where = []
    args = []
    if leagues:
        names = [str(name).strip().lower() for name in leagues if str(name).strip()]
        if names:
            placeholders = ",".join("?" for _ in names)
            where.append(f"lower(league) IN ({placeholders})")
            args.extend(names)
    if sport:
        where.append("lower(sport) = ?")
        args.append(str(sport).strip().lower())
    sql = (
        "SELECT league, sport, league_label, captured_at, game_count, payload_json "
        "FROM sdv_model_snapshots"
    )
    if where:
        sql += " WHERE " + " AND ".join(where)
    sql += " ORDER BY league"
    statement = db.prepare(sql)
    binder = getattr(statement, "bind", None)
    if args and callable(binder):
        statement = binder(*args)
    result = await statement.run() if not callable(getattr(statement, "all", None)) else await statement.all()
    snapshots = []
    for raw_row in rows_from_result(result):
        row = to_plain(raw_row)
        if isinstance(row, dict):
            snapshots.append(_snapshot_from_row(row))
    return snapshots


async def _load_last_run_from_db(db):
    await ensure_schema(db)
    statement = db.prepare(
        "SELECT id, started_at, finished_at, leagues_ok, leagues_failed, game_count, errors, ok "
        "FROM sdv_collector_runs ORDER BY id DESC LIMIT 1"
    )
    if callable(getattr(statement, "first", None)):
        row = await statement.first()
        plain = to_plain(row)
        return _run_from_row(plain) if isinstance(plain, dict) else None
    result = await statement.run() if not callable(getattr(statement, "all", None)) else await statement.all()
    rows = rows_from_result(result)
    if not rows:
        return None
    row = to_plain(rows[0])
    return _run_from_row(row) if isinstance(row, dict) else None


async def load_snapshots(env, leagues=None, sport=None):
    db = get_db(env)
    memory = db is None
    if memory:
        result = []
        league_filter = {str(name).lower() for name in (leagues or []) if str(name).strip()}
        sport_filter = str(sport or "").strip().lower()
        for key in sorted(_MEMORY["snapshots"]):
            snapshot = _MEMORY["snapshots"][key]
            if league_filter and str(snapshot.get("league") or "").lower() not in league_filter:
                continue
            if sport_filter and str(snapshot.get("sport") or "").lower() != sport_filter:
                continue
            result.append(snapshot)
        return result
    try:
        return await load_snapshots_from_db(db, leagues=leagues, sport=sport)
    except Exception:
        fallback_db = get_fallback_db(env)
        if fallback_db is None:
            raise
        return await load_snapshots_from_db(fallback_db, leagues=leagues, sport=sport)


async def load_last_run(env):
    db = get_db(env)
    if db is None:
        return _MEMORY["runs"][0] if _MEMORY["runs"] else None
    try:
        return await _load_last_run_from_db(db)
    except Exception:
        fallback_db = get_fallback_db(env)
        if fallback_db is None:
            raise
        return await _load_last_run_from_db(fallback_db)


def _count_rows(result):
    rows = rows_from_result(result)
    if not rows:
        return 0
    row = to_plain(rows[0])
    if not isinstance(row, dict):
        return 0
    try:
        return int(row.get("count") or 0)
    except (TypeError, ValueError):
        return 0


def _tick_batches(ticks, captured_at=None):
    groups = {}
    fallback_stamp = int(captured_at) if captured_at is not None else 0
    for tick in ticks or []:
        if not isinstance(tick, dict):
            continue
        stamp = int(tick.get("capturedAt") or fallback_stamp)
        groups.setdefault(stamp, []).append(tick)
    return [
        {"capturedAt": stamp, "ticks": items}
        for stamp, items in groups.items()
    ]


def _tick_statements(db, batch):
    stamp = int(batch["capturedAt"])
    payload = json.dumps(batch.get("ticks") or [], separators=(",", ":"))
    cutoff = stamp - _TICK_RETENTION_MS if stamp > 0 else 0
    statements = []
    if cutoff > 0:
        statements.append(
            _bind_statement(
                db,
                "DELETE FROM sdv_odds_tick_batches WHERE captured_at < ?",
                (cutoff,),
            )
        )
    statements.append(
        _bind_statement(
            db,
            "INSERT OR REPLACE INTO sdv_odds_tick_batches "
            "(captured_at, tick_count, payload_json) VALUES (?, ?, ?)",
            (stamp, len(batch.get("ticks") or []), payload),
        )
    )
    return statements


async def _write_tick_batches_db(db, batches):
    await ensure_schema(db)
    statements = []
    for batch in batches:
        statements.extend(_tick_statements(db, batch))
    if not statements:
        return
    batch_fn = getattr(db, "batch", None)
    if callable(batch_fn):
        await batch_fn(statements)
        return
    for statement in statements:
        await statement.run()


async def save_odds_ticks(env, ticks, captured_at=None):
    """Append changed ticks; one D1/SQLite row holds one run's changed ticks."""
    batches = _tick_batches(ticks, captured_at=captured_at)
    if not batches:
        return storage_kind(env)
    db = get_db(env)
    if db is None:
        for batch in batches:
            memory_append_ticks(batch["ticks"], batch["capturedAt"])
        return "memory"
    try:
        await _write_tick_batches_db(db, batches)
        return storage_kind(env)
    except Exception as primary_error:
        fallback_db = get_fallback_db(env)
        if fallback_db is None:
            raise
        try:
            await _write_tick_batches_db(fallback_db, batches)
            return "d1-fallback"
        except Exception:
            raise primary_error


def _flatten_tick_batches(rows):
    ticks = []
    for row in rows or []:
        if not isinstance(row, dict):
            continue
        payload = row.get("payload_json")
        if isinstance(payload, str):
            try:
                payload = json.loads(payload)
            except Exception:
                payload = []
        if isinstance(payload, list):
            ticks.extend(item for item in payload if isinstance(item, dict))
    return ticks


def _filter_ticks(ticks, game_id=None, league=None, limit=_TICK_LIMIT):
    game_filter = str(game_id or "").strip()
    league_filter = str(league or "").strip().lower()
    matched = []
    for tick in ticks:
        if game_filter and str(tick.get("gameId") or "") != game_filter:
            continue
        if league_filter and str(tick.get("league") or "").lower() != league_filter:
            continue
        matched.append(tick)
    matched.sort(key=lambda item: int(item.get("capturedAt") or 0))
    try:
        cap = max(1, min(_TICK_LIMIT, int(limit)))
    except (TypeError, ValueError):
        cap = _TICK_LIMIT
    return matched[-cap:]


async def _load_tick_batches_from_db(db):
    await ensure_schema(db)
    statement = db.prepare(
        "SELECT captured_at, tick_count, payload_json FROM sdv_odds_tick_batches "
        "ORDER BY captured_at DESC LIMIT ?"
    )
    binder = getattr(statement, "bind", None)
    if callable(binder):
        statement = binder(_TICK_BATCH_LIMIT)
    result = await statement.run() if not callable(getattr(statement, "all", None)) else await statement.all()
    return rows_from_result(result)


async def load_ticks(env, game_id=None, league=None, limit=_TICK_LIMIT):
    db = get_db(env)
    if db is None:
        flat = [tick for batch in _MEMORY["ticks"] for tick in batch.get("ticks") or []]
        return _filter_ticks(flat, game_id=game_id, league=league, limit=limit)
    try:
        rows = await _load_tick_batches_from_db(db)
    except Exception:
        fallback_db = get_fallback_db(env)
        if fallback_db is None:
            raise
        rows = await _load_tick_batches_from_db(fallback_db)
    return _filter_ticks(_flatten_tick_batches([to_plain(row) for row in rows]), game_id=game_id, league=league, limit=limit)


async def _clear_db(db):
    await ensure_schema(db)
    snapshots = _count_rows(
        await db.prepare("SELECT COUNT(*) AS count FROM sdv_model_snapshots").run()
    )
    runs = _count_rows(
        await db.prepare("SELECT COUNT(*) AS count FROM sdv_collector_runs").run()
    )
    await db.prepare("DELETE FROM sdv_model_snapshots").run()
    await db.prepare("DELETE FROM sdv_collector_runs").run()
    await db.prepare("DELETE FROM sdv_odds_tick_batches").run()
    return {"snapshots": snapshots, "runs": runs}


async def clear_all(env):
    """Delete all stored snapshots and collector runs. Returns removed counts."""
    db = get_db(env)
    if db is None:
        counts = {
            "snapshots": len(_MEMORY["snapshots"]),
            "runs": len(_MEMORY["runs"]),
        }
        reset_memory()
        return counts
    fallback_db = get_fallback_db(env)
    try:
        counts = await _clear_db(db)
    except Exception:
        if fallback_db is None:
            raise
        return await _clear_db(fallback_db)
    if fallback_db is not None:
        try:
            await _clear_db(fallback_db)
        except Exception:
            pass
    return counts
