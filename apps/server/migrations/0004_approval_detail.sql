-- The approval card needs to say what will happen, not only why it is asked.
ALTER TABLE approvals ADD COLUMN tool TEXT;
ALTER TABLE approvals ADD COLUMN args_summary TEXT;

-- One pending card per bot+conversation was "one per bot", which made two open conversations
-- collide on the UNIQUE index. NULL conversations (bot-wide cards) are coalesced to ''.
DROP INDEX IF EXISTS approvals_one_pending;
CREATE UNIQUE INDEX IF NOT EXISTS approvals_one_pending
  ON approvals(bot_id, COALESCE(conversation_id, '')) WHERE status = 'pending';
