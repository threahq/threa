
CREATE TABLE IF NOT EXISTS saved_suggestions (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  stream_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  title TEXT NOT NULL,
  context TEXT,
  source_message_ids TEXT[] NOT NULL DEFAULT '{}',
  due_at TIMESTAMPTZ,
  confidence REAL,
  status TEXT NOT NULL DEFAULT 'suggested',
  saved_message_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  status_changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_saved_suggestions_dedup
  ON saved_suggestions (workspace_id, conversation_id, user_id, title);

CREATE INDEX IF NOT EXISTS idx_saved_suggestions_list
  ON saved_suggestions (workspace_id, user_id, created_at DESC)
  WHERE status = 'suggested';

CREATE INDEX IF NOT EXISTS idx_saved_suggestions_dismissed
  ON saved_suggestions (workspace_id, stream_id, status_changed_at DESC)
  WHERE status = 'dismissed';

CREATE INDEX IF NOT EXISTS idx_saved_suggestions_conversation
  ON saved_suggestions (workspace_id, conversation_id);
