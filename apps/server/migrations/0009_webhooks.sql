-- Operator-configured callbacks. The secret is used to HMAC the exact request body.
CREATE TABLE IF NOT EXISTS webhooks (
  id               TEXT PRIMARY KEY,
  url              TEXT NOT NULL,
  secret           TEXT NOT NULL,
  enabled          INTEGER NOT NULL DEFAULT 1,
  created_at       INTEGER NOT NULL,
  last_delivery_at INTEGER,
  last_status      TEXT
);

-- One delivery per (webhook, job, event); a repeated terminal plan update must not fire twice.
CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id         TEXT PRIMARY KEY,
  webhook_id TEXT NOT NULL,
  job_id     TEXT NOT NULL,
  event      TEXT NOT NULL,
  status     TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(webhook_id, job_id, event)
);
