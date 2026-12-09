
ALTER TABLE saved_messages ALTER COLUMN message_id DROP NOT NULL;
ALTER TABLE saved_messages ALTER COLUMN stream_id DROP NOT NULL;
ALTER TABLE saved_messages ADD COLUMN IF NOT EXISTS title TEXT;
ALTER TABLE saved_messages ADD COLUMN IF NOT EXISTS note TEXT;

DROP INDEX IF EXISTS idx_saved_messages_unique;
CREATE UNIQUE INDEX IF NOT EXISTS idx_saved_messages_unique
  ON saved_messages (workspace_id, user_id, message_id)
  WHERE message_id IS NOT NULL;


ALTER TABLE user_activity ALTER COLUMN stream_id DROP NOT NULL;
ALTER TABLE user_activity ALTER COLUMN message_id DROP NOT NULL;
