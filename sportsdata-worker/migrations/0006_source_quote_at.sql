-- Upstream quote timestamp, separate from worker UTC captured_at.
ALTER TABLE sharp_snapshots ADD COLUMN source_quote_at INTEGER;
ALTER TABLE odds_snapshots ADD COLUMN source_quote_at INTEGER;
