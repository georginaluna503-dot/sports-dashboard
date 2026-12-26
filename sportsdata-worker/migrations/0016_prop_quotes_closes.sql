CREATE TABLE IF NOT EXISTS prop_quotes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL,
  player_key TEXT NOT NULL,
  market TEXT NOT NULL,
  line REAL NOT NULL,
  book TEXT NOT NULL,
  over_odds INTEGER NOT NULL,
  under_odds INTEGER NOT NULL,
  start_ts INTEGER NOT NULL,
  quoted_ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_prop_quotes_lookup
  ON prop_quotes(event_id, player_key, market, line, quoted_ts);

CREATE TABLE IF NOT EXISTS prop_closes (
  event_id TEXT NOT NULL,
  player_key TEXT NOT NULL,
  market TEXT NOT NULL,
  line REAL NOT NULL,
  book TEXT NOT NULL,
  over_odds INTEGER NOT NULL,
  under_odds INTEGER NOT NULL,
  fair_over REAL NOT NULL,
  fair_under REAL NOT NULL,
  closed_ts INTEGER NOT NULL,
  PRIMARY KEY (event_id, player_key, market, line, book)
);
