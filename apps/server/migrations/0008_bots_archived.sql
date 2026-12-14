-- Archived bots stay in historical plans and messages but are not offered to new work.
ALTER TABLE bots ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;
