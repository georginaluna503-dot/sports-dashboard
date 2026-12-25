CREATE TABLE IF NOT EXISTS player_baselines (
  baseline_key TEXT PRIMARY KEY,
  sport TEXT,
  league TEXT,
  player TEXT,
  normalized_player TEXT,
  team TEXT,
  position TEXT,
  games_played INTEGER,
  per36 REAL,
  usage REAL,
  season_avg REAL,
  rolling_avg REAL,
  sd REAL,
  payload TEXT,
  updated_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_player_baselines_player ON player_baselines(normalized_player);
CREATE INDEX IF NOT EXISTS idx_player_baselines_league ON player_baselines(league);
