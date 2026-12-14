CREATE TABLE IF NOT EXISTS notifications (
  id              TEXT PRIMARY KEY,
  dedupe_key      TEXT NOT NULL UNIQUE,
  kind            TEXT NOT NULL,
  title           TEXT NOT NULL,
  body            TEXT NOT NULL,
  conversation_id TEXT,
  job_id          TEXT,
  approval_id     TEXT,
  created_at      INTEGER NOT NULL,
  read_at         INTEGER
);

CREATE INDEX IF NOT EXISTS notifications_recent ON notifications(created_at DESC);
CREATE INDEX IF NOT EXISTS notifications_unread ON notifications(read_at) WHERE read_at IS NULL;
