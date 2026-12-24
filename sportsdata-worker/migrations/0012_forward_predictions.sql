-- Immutable pregame forward-test picks logged before kickoff.
CREATE TABLE IF NOT EXISTS forward_predictions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_key TEXT NOT NULL,
  league TEXT NOT NULL DEFAULT '',
  sport TEXT NOT NULL DEFAULT '',
  matchup TEXT NOT NULL DEFAULT '',
  side TEXT NOT NULL DEFAULT 'HOME',
  market TEXT NOT NULL DEFAULT 'moneyline-two-way',
  prediction_at INTEGER NOT NULL,
  kickoff_at INTEGER NOT NULL,
  received_at INTEGER NOT NULL,
  params_hash TEXT NOT NULL DEFAULT '',
  model_probability REAL NOT NULL,
  market_probability REAL NOT NULL,
  sharp_event_key TEXT NOT NULL DEFAULT '',
  sharp_home_ml INTEGER,
  sharp_away_ml INTEGER,
  sharp_captured_at INTEGER,
  quote_json TEXT NOT NULL DEFAULT '',
  params_json TEXT NOT NULL DEFAULT '',
  record_json TEXT NOT NULL,
  UNIQUE(event_key, market)
);
CREATE INDEX IF NOT EXISTS idx_forward_predictions_kickoff ON forward_predictions(kickoff_at);
CREATE INDEX IF NOT EXISTS idx_forward_predictions_received ON forward_predictions(received_at);
