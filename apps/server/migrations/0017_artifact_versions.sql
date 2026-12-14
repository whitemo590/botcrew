-- Content snapshots make "old version" mean old bytes, not just an old hash row.
CREATE TABLE IF NOT EXISTS artifact_versions (
  artifact_id TEXT PRIMARY KEY,
  content     TEXT NOT NULL,
  sha256      TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);
