DROP INDEX IF EXISTS idx_bot_invocations_active_source_actor_trigger;

CREATE UNIQUE INDEX idx_bot_invocations_active_source_actor_trigger
  ON bot_invocations (workspace_id, source_message_id, actor_type, actor_id, trigger)
  WHERE status IN ('pending', 'claimed') AND trigger <> 'reaction';

CREATE UNIQUE INDEX IF NOT EXISTS idx_bot_invocations_pending_reaction
  ON bot_invocations (workspace_id, source_message_id, actor_id)
  WHERE trigger = 'reaction' AND status = 'pending';
