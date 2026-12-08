-- Append-only: conversations now record their members.
-- Old rows read as '[]', which the protocol defines as "every bot", so an existing database
-- keeps working after the upgrade without a data rewrite.
ALTER TABLE conversations ADD COLUMN members_json TEXT NOT NULL DEFAULT '[]';
