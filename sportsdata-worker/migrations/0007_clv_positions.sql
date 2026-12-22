-- Server-side CLV lifecycle: open (first quote), taken (model signal),
-- close (last pre-kickoff quote frozen at start_time). Sharp scope covers
-- moneyline, spread, total and game props; player props use consensus kind.
CREATE TABLE IF NOT EXISTS clv_signals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL DEFAULT 'sharp',
  provider TEXT NOT NULL DEFAULT 'Pinnacle',
  event_key TEXT NOT NULL,
  market TEXT NOT NULL DEFAULT 'moneyline',
  side TEXT NOT NULL,
  event_start_ms INTEGER,
  opened_at INTEGER,
  open_prob REAL,
  taken_at INTEGER NOT NULL,
  taken_prob REAL,
  closed_at INTEGER,
  close_prob REAL,
  clv_pct REAL,
  source TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL,
  UNIQUE(kind, provider, event_key, market, side)
);
CREATE INDEX IF NOT EXISTS idx_clv_signals_event ON clv_signals(kind, provider, event_key);
CREATE INDEX IF NOT EXISTS idx_clv_signals_taken ON clv_signals(taken_at);
