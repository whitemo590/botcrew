-- Recurring jobs. Times are local wall-clock; next_run_at is precomputed so the worker only
-- compares a timestamp and does not need a cron parser at runtime.
CREATE TABLE IF NOT EXISTS schedules (
  id           TEXT PRIMARY KEY,
  template_id  TEXT NOT NULL,
  title        TEXT NOT NULL,
  topic        TEXT NOT NULL,
  frequency    TEXT NOT NULL CHECK (frequency IN ('daily','weekly')),
  hour         INTEGER NOT NULL,
  minute       INTEGER NOT NULL,
  weekday      INTEGER,
  enabled      INTEGER NOT NULL DEFAULT 1,
  next_run_at  INTEGER NOT NULL,
  last_run_at  INTEGER,
  last_job_id  TEXT,
  created_at   INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS schedules_due ON schedules(enabled, next_run_at);
