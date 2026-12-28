CREATE TABLE IF NOT EXISTS boot_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  built_at INTEGER NOT NULL,
  payload TEXT NOT NULL,
  etag TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_boot_snapshots_built_at
  ON boot_snapshots(built_at);
