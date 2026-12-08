CREATE TABLE IF NOT EXISTS bots (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL UNIQUE,
  role        TEXT NOT NULL,
  model       TEXT NOT NULL,
  norms       TEXT NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS conversations (
  id         TEXT PRIMARY KEY,
  kind       TEXT NOT NULL CHECK (kind IN ('direct','group')),
  title      TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
  id              TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id),
  run_id          TEXT,
  role            TEXT NOT NULL CHECK (role IN ('user','bot','system')),
  author_id       TEXT,
  content_json    TEXT NOT NULL CHECK (json_valid(content_json)),
  created_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_by_conversation ON messages(conversation_id, created_at);

CREATE TABLE IF NOT EXISTS runs (
  id              TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id),
  bot_id          TEXT NOT NULL REFERENCES bots(id),
  kind            TEXT NOT NULL CHECK (kind IN ('chat','step')),
  plan_id         TEXT,
  step_id         TEXT,
  -- Makes re-dispatch after a crash return the same run instead of starting a second one.
  dispatch_key    TEXT UNIQUE,
  status          TEXT NOT NULL,
  error_code      TEXT,
  started_at      INTEGER NOT NULL,
  finished_at     INTEGER
);

CREATE TABLE IF NOT EXISTS approvals (
  id              TEXT PRIMARY KEY,
  run_id          TEXT,
  bot_id          TEXT NOT NULL REFERENCES bots(id),
  conversation_id TEXT,
  category        TEXT NOT NULL,
  question        TEXT NOT NULL,
  reason_code     TEXT NOT NULL,
  steps_json      TEXT NOT NULL CHECK (json_valid(steps_json)),
  facts_hash      TEXT NOT NULL,
  scope_json      TEXT CHECK (scope_json IS NULL OR json_valid(scope_json)),
  status          TEXT NOT NULL CHECK (status IN ('pending','allowed','denied','expired')),
  decision        TEXT,
  created_at      INTEGER NOT NULL,
  expires_at      INTEGER NOT NULL,
  decided_at      INTEGER
);
-- One bot, one pending card: a constraint, not a convention.
CREATE UNIQUE INDEX IF NOT EXISTS approvals_one_pending
  ON approvals(bot_id) WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS grants (
  id              TEXT PRIMARY KEY,
  bot_id          TEXT NOT NULL REFERENCES bots(id),
  conversation_id TEXT,
  category        TEXT NOT NULL,
  scope_json      TEXT NOT NULL CHECK (json_valid(scope_json)),
  created_at      INTEGER NOT NULL,
  -- Soft delete: the audit trail must still be able to say "this grant existed".
  revoked_at      INTEGER
);
CREATE INDEX IF NOT EXISTS grants_by_bot ON grants(bot_id, revoked_at);

CREATE TABLE IF NOT EXISTS audit_log (
  id              TEXT PRIMARY KEY,
  ts              INTEGER NOT NULL,
  kind            TEXT NOT NULL,
  origin          TEXT NOT NULL,
  bot_id          TEXT,
  run_id          TEXT,
  conversation_id TEXT,
  summary         TEXT NOT NULL,
  detail_json     TEXT CHECK (detail_json IS NULL OR json_valid(detail_json))
);
CREATE INDEX IF NOT EXISTS audit_by_ts ON audit_log(ts);
CREATE INDEX IF NOT EXISTS audit_by_bot ON audit_log(bot_id, ts);
CREATE INDEX IF NOT EXISTS audit_by_kind ON audit_log(kind, ts);

CREATE TABLE IF NOT EXISTS plans (
  id              TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id),
  cycle_id        TEXT NOT NULL,
  status          TEXT NOT NULL,
  plan_json       TEXT NOT NULL CHECK (json_valid(plan_json)),
  created_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS plans_by_conversation ON plans(conversation_id, created_at);

-- The transactional outbox. Row order is the sequence number; `handled` is set in the same
-- transaction as the state change it belongs to.
CREATE TABLE IF NOT EXISTS group_events (
  seq        INTEGER PRIMARY KEY AUTOINCREMENT,
  plan_id    TEXT NOT NULL,
  cycle_id   TEXT NOT NULL,
  kind       TEXT NOT NULL,
  fact_json  TEXT NOT NULL CHECK (json_valid(fact_json)),
  run_id     TEXT,
  handled    INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS group_events_pending ON group_events(handled, seq);

CREATE TABLE IF NOT EXISTS memory_items (
  id           TEXT PRIMARY KEY,
  scope        TEXT NOT NULL CHECK (scope IN ('bot','group')),
  owner_id     TEXT NOT NULL,
  layer        TEXT NOT NULL CHECK (layer IN ('resident','reference')),
  text         TEXT NOT NULL,
  source       TEXT NOT NULL,
  confirmed    INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL,
  last_used_at INTEGER
);
CREATE INDEX IF NOT EXISTS memory_by_owner ON memory_items(scope, owner_id);

CREATE TABLE IF NOT EXISTS memory_proposals (
  id         TEXT PRIMARY KEY,
  scope      TEXT NOT NULL,
  owner_id   TEXT NOT NULL,
  text       TEXT NOT NULL,
  layer      TEXT NOT NULL,
  reason     TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'pending'
);

CREATE TABLE IF NOT EXISTS mcp_servers (
  id              TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  transport       TEXT NOT NULL DEFAULT 'stdio',
  command         TEXT NOT NULL,
  args_json       TEXT NOT NULL CHECK (json_valid(args_json)),
  enabled         INTEGER NOT NULL DEFAULT 1,
  read_only_json  TEXT NOT NULL CHECK (json_valid(read_only_json))
);

CREATE TABLE IF NOT EXISTS kv (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL
);
