-- Last written quote state per provider/event. The collector writes a snapshot
-- row only when this state changes, which cuts D1 rows written and keeps feed
-- scans smaller. Prune removes old state rows with their snapshots.
CREATE TABLE IF NOT EXISTS quote_state (
  kind TEXT NOT NULL,
  provider TEXT NOT NULL,
  event_key TEXT NOT NULL,
  signature TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (kind, provider, event_key)
);
CREATE INDEX IF NOT EXISTS idx_quote_state_updated ON quote_state(updated_at);
