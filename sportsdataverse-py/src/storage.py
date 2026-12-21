"""D1 persistence with an in-memory fallback for tests and local runs."""

import json

_MEMORY = {"snapshots": {}, "runs": []}
_RUN_LIMIT = 50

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
)


def reset_memory():
    _MEMORY["snapshots"] = {}
    _MEMORY["runs"] = []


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


def storage_kind(env):
    return "d1" if get_db(env) is not None else "memory"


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


async def ensure_schema(db):
    for statement in SCHEMA_STATEMENTS:
        await db.prepare(statement).run()


async def save_snapshots(env, snapshots, run):
    db = get_db(env)
    if db is None:
        memory_save(snapshots, run)
        return "memory"
    await ensure_schema(db)
    for snapshot in snapshots:
        row = _snapshot_row(snapshot)
        await (
            db.prepare(
                "INSERT INTO sdv_model_snapshots "
                "(league, sport, league_label, captured_at, game_count, payload_json) "
                "VALUES (?, ?, ?, ?, ?, ?) "
                "ON CONFLICT(league) DO UPDATE SET "
                "sport = excluded.sport, league_label = excluded.league_label, "
                "captured_at = excluded.captured_at, game_count = excluded.game_count, "
                "payload_json = excluded.payload_json"
            )
            .bind(
                row["league"],
                row["sport"],
                row["label"],
                row["capturedAt"],
                row["gameCount"],
                row["payload"],
            )
            .run()
        )
    if run is not None:
        await (
            db.prepare(
                "INSERT INTO sdv_collector_runs "
                "(started_at, finished_at, leagues_ok, leagues_failed, game_count, errors, ok) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)"
            )
            .bind(
                int(run["startedAt"]),
                int(run["finishedAt"]),
                int(run["leaguesOk"]),
                int(run["leaguesFailed"]),
                int(run["gameCount"]),
                json.dumps(run.get("errors", []), separators=(",", ":")),
                1 if run.get("ok") else 0,
            )
            .run()
        )
    return "d1"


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


async def load_snapshots(env):
    db = get_db(env)
    if db is None:
        return [_MEMORY["snapshots"][key] for key in sorted(_MEMORY["snapshots"])]
    await ensure_schema(db)
    result = await db.prepare(
        "SELECT league, sport, league_label, captured_at, game_count, payload_json "
        "FROM sdv_model_snapshots ORDER BY league"
    ).run()
    snapshots = []
    for raw_row in rows_from_result(result):
        row = to_plain(raw_row)
        if not isinstance(row, dict):
            continue
        try:
            payload = json.loads(row.get("payload_json") or "{}")
        except Exception:
            payload = {}
        games = payload.get("games") if isinstance(payload, dict) else []
        if not isinstance(games, list):
            games = []
        snapshots.append(
            {
                "league": str(row.get("league") or ""),
                "sport": str(row.get("sport") or ""),
                "label": str(row.get("league_label") or row.get("league") or ""),
                "capturedAt": int(row.get("captured_at") or 0),
                "gameCount": int(row.get("game_count") or len(games)),
                "games": games,
            }
        )
    return snapshots


async def load_last_run(env):
    db = get_db(env)
    if db is None:
        return _MEMORY["runs"][0] if _MEMORY["runs"] else None
    await ensure_schema(db)
    result = await db.prepare(
        "SELECT id, started_at, finished_at, leagues_ok, leagues_failed, game_count, errors, ok "
        "FROM sdv_collector_runs ORDER BY id DESC LIMIT 1"
    ).run()
    rows = rows_from_result(result)
    if not rows:
        return None
    row = to_plain(rows[0])
    return _run_from_row(row) if isinstance(row, dict) else None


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
    await ensure_schema(db)
    snapshots = _count_rows(
        await db.prepare("SELECT COUNT(*) AS count FROM sdv_model_snapshots").run()
    )
    runs = _count_rows(
        await db.prepare("SELECT COUNT(*) AS count FROM sdv_collector_runs").run()
    )
    await db.prepare("DELETE FROM sdv_model_snapshots").run()
    await db.prepare("DELETE FROM sdv_collector_runs").run()
    return {"snapshots": snapshots, "runs": runs}
