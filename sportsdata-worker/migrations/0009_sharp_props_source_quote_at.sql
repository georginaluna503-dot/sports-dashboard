-- Preserve the Pinnacle markets quote time on player props so prop freshness
-- and CLV timestamps use the source quote, not collection time.
ALTER TABLE sharp_props ADD COLUMN source_quote_at INTEGER;
