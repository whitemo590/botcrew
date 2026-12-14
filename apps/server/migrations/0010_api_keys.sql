-- API keys authenticate machine clients; the per-key daily cap is enforced against the same
-- usage_events rows, attributed via jobs.api_key_id.
CREATE TABLE IF NOT EXISTS api_keys (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  prefix           TEXT NOT NULL,
  secret_hash      TEXT NOT NULL UNIQUE,
  daily_budget_usd REAL NOT NULL DEFAULT 0,
  enabled          INTEGER NOT NULL DEFAULT 1,
  created_at       INTEGER NOT NULL,
  last_used_at     INTEGER
);

ALTER TABLE jobs ADD COLUMN api_key_id TEXT;
ALTER TABLE usage_events ADD COLUMN api_key_id TEXT;

CREATE INDEX IF NOT EXISTS jobs_by_api_key ON jobs(api_key_id, created_at DESC);
CREATE INDEX IF NOT EXISTS usage_by_api_key ON usage_events(api_key_id, created_at);
