-- sportsdataverse-py: modeling snapshots and collector runs.
-- Tables use the sdv_ prefix so they can share a database with other Workers.
CREATE TABLE IF NOT EXISTS sdv_model_snapshots (
  league TEXT PRIMARY KEY,
  sport TEXT NOT NULL,
  league_label TEXT NOT NULL DEFAULT '',
  captured_at INTEGER NOT NULL,
  game_count INTEGER NOT NULL DEFAULT 0,
  payload_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sdv_collector_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at INTEGER NOT NULL,
  finished_at INTEGER NOT NULL,
  leagues_ok INTEGER NOT NULL DEFAULT 0,
  leagues_failed INTEGER NOT NULL DEFAULT 0,
  game_count INTEGER NOT NULL DEFAULT 0,
  errors TEXT NOT NULL DEFAULT '[]',
  ok INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_sdv_runs_started ON sdv_collector_runs(started_at);
