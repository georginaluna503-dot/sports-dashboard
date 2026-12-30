-- Per-market prop grading in Neon Postgres.
CREATE TABLE IF NOT EXISTS prop_market_evals (
  id BIGSERIAL PRIMARY KEY,
  eval_ts TIMESTAMPTZ NOT NULL DEFAULT now(),
  event_id TEXT NOT NULL,
  sport TEXT NOT NULL,
  league TEXT,
  athlete_id TEXT,
  market_type TEXT NOT NULL,
  line DOUBLE PRECISION NOT NULL,
  period TEXT NOT NULL DEFAULT 'FULL_GAME',
  side TEXT NOT NULL,
  p_model DOUBLE PRECISION,
  p_mkt_fair DOUBLE PRECISION,
  p_blend DOUBLE PRECISION,
  open_odds DOUBLE PRECISION,
  close_odds DOUBLE PRECISION,
  clv_pct DOUBLE PRECISION,
  settled_outcome TEXT,
  brier DOUBLE PRECISION,
  logloss DOUBLE PRECISION,
  pnl_units DOUBLE PRECISION
);

CREATE INDEX IF NOT EXISTS idx_prop_market_evals_market_ts
  ON prop_market_evals (market_type, eval_ts);

CREATE INDEX IF NOT EXISTS idx_prop_market_evals_event_athlete_market_line_period
  ON prop_market_evals (event_id, athlete_id, market_type, line, period);