-- Give each delivery an owner-visible outcome. A row that exhausts retries stays as "dead"
-- instead of disappearing, so an operator can inspect (and later replay) it.
ALTER TABLE webhook_deliveries ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE webhook_deliveries ADD COLUMN updated_at INTEGER;
ALTER TABLE webhook_deliveries ADD COLUMN last_error TEXT;
