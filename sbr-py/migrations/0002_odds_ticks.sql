-- Changed-odds ticks for transition and CLV history.
-- One row per collection run with at least one changed market.
CREATE TABLE IF NOT EXISTS sbr_odds_tick_batches (
  captured_at INTEGER PRIMARY KEY,
  tick_count INTEGER NOT NULL DEFAULT 0,
  payload_json TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sbr_tick_batches_captured ON sbr_odds_tick_batches(captured_at);
