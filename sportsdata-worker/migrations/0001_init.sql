-- Scheduled odds collector + Pinnacle sharp benchmark snapshots.
CREATE TABLE IF NOT EXISTS odds_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_key TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  provider_name TEXT NOT NULL,
  sport TEXT NOT NULL,
  league TEXT NOT NULL,
  away TEXT NOT NULL,
  home TEXT NOT NULL,
  start_ms INTEGER,
  captured_at INTEGER NOT NULL,
  home_ml INTEGER,
  away_ml INTEGER,
  draw_ml INTEGER,
  spread REAL,
  total REAL,
  is_pregame INTEGER NOT NULL DEFAULT 1,
  is_closing INTEGER NOT NULL DEFAULT 0,
  UNIQUE(event_key, provider_id, captured_at)
);
CREATE INDEX IF NOT EXISTS idx_odds_event_time ON odds_snapshots(event_key, captured_at);
CREATE INDEX IF NOT EXISTS idx_odds_captured ON odds_snapshots(captured_at);

CREATE TABLE IF NOT EXISTS sharp_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_key TEXT NOT NULL,
  provider TEXT NOT NULL,
  sport TEXT NOT NULL,
  league TEXT NOT NULL,
  away TEXT NOT NULL,
  home TEXT NOT NULL,
  start_ms INTEGER,
  captured_at INTEGER NOT NULL,
  source TEXT NOT NULL,
  home_ml INTEGER,
  away_ml INTEGER,
  draw_ml INTEGER,
  spread REAL,
  spread_odds INTEGER,
  total REAL,
  over_odds INTEGER,
  under_odds INTEGER,
  is_closing INTEGER NOT NULL DEFAULT 0,
  UNIQUE(provider, event_key, captured_at)
);
CREATE INDEX IF NOT EXISTS idx_sharp_event_time ON sharp_snapshots(provider, event_key, captured_at);
CREATE INDEX IF NOT EXISTS idx_sharp_captured ON sharp_snapshots(captured_at);

CREATE TABLE IF NOT EXISTS collector_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at INTEGER NOT NULL,
  finished_at INTEGER NOT NULL,
  odds_count INTEGER NOT NULL DEFAULT 0,
  sharp_count INTEGER NOT NULL DEFAULT 0,
  errors TEXT NOT NULL DEFAULT '',
  ok INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_runs_started ON collector_runs(started_at);
