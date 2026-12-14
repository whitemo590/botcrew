-- One row per model call, so a receipt can explain where the money went.
CREATE TABLE IF NOT EXISTS usage_events (
  id              TEXT PRIMARY KEY,
  run_id          TEXT,
  conversation_id TEXT NOT NULL,
  plan_id         TEXT,
  step_id         TEXT,
  bot_id          TEXT,
  model           TEXT NOT NULL,
  input_tokens    INTEGER NOT NULL,
  output_tokens   INTEGER NOT NULL,
  usd             REAL NOT NULL,
  created_at      INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS usage_by_plan ON usage_events(plan_id, created_at);
CREATE INDEX IF NOT EXISTS usage_by_conversation ON usage_events(conversation_id, created_at);
