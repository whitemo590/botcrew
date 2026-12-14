-- Every file a plan actually delivered, captured after a step runs.
-- The hash makes "this is the version I accepted" checkable later; same content is one row.
CREATE TABLE IF NOT EXISTS artifacts (
  id              TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id),
  plan_id         TEXT NOT NULL,
  step_id         TEXT NOT NULL,
  run_id          TEXT,
  path            TEXT NOT NULL,
  kind            TEXT NOT NULL CHECK (kind IN ('md','html','svg','json','other')),
  bytes           INTEGER NOT NULL,
  sha256          TEXT NOT NULL,
  created_at      INTEGER NOT NULL,
  accepted_at     INTEGER
);

-- Re-running a step with the same bytes must not create a second "version".
CREATE UNIQUE INDEX IF NOT EXISTS artifacts_content
  ON artifacts(conversation_id, path, sha256);
CREATE INDEX IF NOT EXISTS artifacts_by_conversation
  ON artifacts(conversation_id, created_at DESC);
CREATE INDEX IF NOT EXISTS artifacts_by_plan
  ON artifacts(plan_id, created_at DESC);
