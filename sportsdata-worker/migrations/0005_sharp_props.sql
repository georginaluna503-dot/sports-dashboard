-- Latest Pinnacle player prop lines per event. Each collector run replaces
-- the rows for an event so the feed always carries current players and lines.
CREATE TABLE IF NOT EXISTS sharp_props (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider TEXT NOT NULL,
  event_key TEXT NOT NULL,
  sport TEXT NOT NULL,
  league TEXT NOT NULL,
  away TEXT NOT NULL,
  home TEXT NOT NULL,
  start_ms INTEGER,
  captured_at INTEGER NOT NULL,
  player TEXT NOT NULL,
  market TEXT NOT NULL,
  line REAL,
  over_odds INTEGER,
  under_odds INTEGER,
  UNIQUE(provider, event_key, player, market, line)
);
CREATE INDEX IF NOT EXISTS idx_sharp_props_event ON sharp_props(provider, event_key);
CREATE INDEX IF NOT EXISTS idx_sharp_props_captured ON sharp_props(captured_at);
