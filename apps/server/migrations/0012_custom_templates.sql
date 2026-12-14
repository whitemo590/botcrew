-- User-imported templates. Steps keep {{topic}} / {{dir}} placeholders and are validated before
-- they are stored, so a shared template cannot smuggle an invalid owner or path into a job.
CREATE TABLE IF NOT EXISTS custom_templates (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL UNIQUE,
  description   TEXT NOT NULL,
  topic_label   TEXT NOT NULL,
  default_title TEXT NOT NULL,
  budget_usd    REAL NOT NULL,
  steps_json    TEXT NOT NULL CHECK (json_valid(steps_json)),
  created_at    INTEGER NOT NULL
);
