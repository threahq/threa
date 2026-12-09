CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_agent_follow_ups_workspace_scheduled
  ON agent_follow_ups (workspace_id, scheduled_for DESC, id DESC);
