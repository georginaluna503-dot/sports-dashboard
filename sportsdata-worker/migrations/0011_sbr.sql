-- SBR (Sportsbook Review / BookmakersReview) data for moneyline, spread,
-- total, player props, calibration records, and model features.
CREATE TABLE IF NOT EXISTS sbr_events (
  event_key TEXT PRIMARY KEY,
  eid INTEGER,
  sport TEXT NOT NULL DEFAULT '',
  league TEXT NOT NULL DEFAULT '',
  away TEXT NOT NULL DEFAULT '',
  home TEXT NOT NULL DEFAULT '',
  start_ms INTEGER,
  source_quote_at INTEGER,
  captured_at INTEGER NOT NULL,
  payload TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sbr_events_start ON sbr_events(start_ms);
CREATE INDEX IF NOT EXISTS idx_sbr_events_league ON sbr_events(league);

CREATE TABLE IF NOT EXISTS sbr_lines (
  event_key TEXT NOT NULL,
  provider TEXT NOT NULL,
  paid INTEGER,
  sport TEXT NOT NULL DEFAULT '',
  league TEXT NOT NULL DEFAULT '',
  away TEXT NOT NULL DEFAULT '',
  home TEXT NOT NULL DEFAULT '',
  start_ms INTEGER,
  market TEXT NOT NULL,
  side TEXT NOT NULL,
  line REAL,
  price INTEGER,
  opening_line REAL,
  opening_price INTEGER,
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  source_quote_at INTEGER,
  PRIMARY KEY (event_key, provider, market, side)
);
CREATE INDEX IF NOT EXISTS idx_sbr_lines_seen ON sbr_lines(last_seen_at);
CREATE INDEX IF NOT EXISTS idx_sbr_lines_start ON sbr_lines(start_ms);

CREATE TABLE IF NOT EXISTS sbr_props (
  event_key TEXT NOT NULL,
  provider TEXT NOT NULL,
  player TEXT NOT NULL,
  market TEXT NOT NULL,
  line REAL,
  sportsbook TEXT NOT NULL DEFAULT '',
  paid INTEGER,
  sport TEXT NOT NULL DEFAULT '',
  league TEXT NOT NULL DEFAULT '',
  away TEXT NOT NULL DEFAULT '',
  home TEXT NOT NULL DEFAULT '',
  start_ms INTEGER,
  over_odds INTEGER,
  under_odds INTEGER,
  source_quote_at INTEGER,
  captured_at INTEGER NOT NULL,
  PRIMARY KEY (event_key, provider, player, market, line)
);
CREATE INDEX IF NOT EXISTS idx_sbr_props_event ON sbr_props(event_key);
CREATE INDEX IF NOT EXISTS idx_sbr_props_captured ON sbr_props(captured_at);

CREATE TABLE IF NOT EXISTS sbr_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at INTEGER NOT NULL,
  finished_at INTEGER NOT NULL,
  ok INTEGER NOT NULL DEFAULT 0,
  events INTEGER NOT NULL DEFAULT 0,
  lines INTEGER NOT NULL DEFAULT 0,
  props INTEGER NOT NULL DEFAULT 0,
  requests INTEGER NOT NULL DEFAULT 0,
  errors TEXT NOT NULL DEFAULT '',
  warnings TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_sbr_runs_started ON sbr_runs(started_at);
