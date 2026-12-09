
CREATE TABLE IF NOT EXISTS member_activity (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  activity_type TEXT NOT NULL,
  stream_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  context JSONB NOT NULL DEFAULT '{}',
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_member_activity_feed
  ON member_activity (member_id, workspace_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_member_activity_unread_by_stream
  ON member_activity (member_id, workspace_id, stream_id)
  WHERE read_at IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_member_activity_dedup
  ON member_activity (member_id, message_id, activity_type, actor_id);
