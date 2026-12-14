-- Memory 2.0: editable, scoped, expiring, and attributable.
ALTER TABLE memory_items ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE memory_items ADD COLUMN expires_at INTEGER;

UPDATE memory_items SET updated_at = created_at WHERE updated_at = 0;
