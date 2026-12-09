
ALTER TABLE user_activity ADD COLUMN IF NOT EXISTS is_self BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE user_activity ADD COLUMN IF NOT EXISTS emoji TEXT;

CREATE INDEX IF NOT EXISTS idx_user_activity_mine
  ON user_activity (user_id, workspace_id, created_at DESC)
  WHERE is_self = TRUE;

DROP INDEX IF EXISTS idx_user_activity_dedup;

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_activity_dedup_non_reaction
  ON user_activity (user_id, message_id, activity_type, actor_id)
  WHERE activity_type <> 'reaction';

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_activity_dedup_reaction
  ON user_activity (user_id, message_id, actor_id, emoji)
  WHERE activity_type = 'reaction';
