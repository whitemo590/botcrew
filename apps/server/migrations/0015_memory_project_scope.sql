-- The original table had CHECK (scope IN ('bot','group')). SQLite cannot alter a CHECK, so
-- rebuild once to add the project scope while preserving every item.
DROP INDEX IF EXISTS memory_by_owner;
ALTER TABLE memory_items RENAME TO memory_items_old;

CREATE TABLE memory_items (
  id           TEXT PRIMARY KEY,
  scope        TEXT NOT NULL CHECK (scope IN ('bot','group','project')),
  owner_id     TEXT NOT NULL,
  layer        TEXT NOT NULL CHECK (layer IN ('resident','reference')),
  text         TEXT NOT NULL,
  source       TEXT NOT NULL,
  confirmed    INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL DEFAULT 0,
  expires_at   INTEGER,
  last_used_at INTEGER
);

INSERT INTO memory_items(id,scope,owner_id,layer,text,source,confirmed,created_at,updated_at,expires_at,last_used_at)
SELECT id,scope,owner_id,layer,text,source,confirmed,created_at,updated_at,expires_at,last_used_at
FROM memory_items_old;

DROP TABLE memory_items_old;
CREATE INDEX IF NOT EXISTS memory_by_owner ON memory_items(scope, owner_id);
