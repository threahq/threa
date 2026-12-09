
DROP INDEX IF EXISTS idx_user_activity_dedup_non_reaction;

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_activity_dedup_non_reaction
  ON user_activity (user_id, message_id, activity_type, actor_id)
  WHERE activity_type NOT IN ('reaction', 'saved_reminder');
