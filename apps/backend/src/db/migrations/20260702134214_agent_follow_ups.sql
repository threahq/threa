
CREATE TABLE IF NOT EXISTS agent_follow_ups (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  stream_id TEXT NOT NULL,
  persona_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  source_conversation_id TEXT,
  note TEXT NOT NULL,
  scheduled_for TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  queue_message_id TEXT,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  status_changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_agent_follow_ups_stream_pending
  ON agent_follow_ups (workspace_id, stream_id, scheduled_for ASC)
  WHERE status = 'pending';
