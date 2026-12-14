-- A job is the product's unit of work. Status is derived from its current plan, so this table
-- only stores identity and linkage; there is no second state machine to keep in sync.
CREATE TABLE IF NOT EXISTS jobs (
  id              TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id),
  plan_id         TEXT,
  title           TEXT NOT NULL,
  template_id     TEXT,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  accepted_at     INTEGER
);

CREATE INDEX IF NOT EXISTS jobs_by_created ON jobs(created_at DESC);
CREATE INDEX IF NOT EXISTS jobs_by_conversation ON jobs(conversation_id);
