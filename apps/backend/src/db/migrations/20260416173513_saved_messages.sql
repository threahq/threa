
CREATE TABLE IF NOT EXISTS saved_messages (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  stream_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'saved',
  remind_at TIMESTAMPTZ,
  reminder_sent_at TIMESTAMPTZ,
  reminder_queue_message_id TEXT,
  saved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  status_changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_saved_messages_unique
  ON saved_messages (workspace_id, user_id, message_id);

CREATE INDEX IF NOT EXISTS idx_saved_messages_saved_list
  ON saved_messages (workspace_id, user_id, saved_at DESC)
  WHERE status = 'saved';

CREATE INDEX IF NOT EXISTS idx_saved_messages_done_list
  ON saved_messages (workspace_id, user_id, status_changed_at DESC)
  WHERE status = 'done';

CREATE INDEX IF NOT EXISTS idx_saved_messages_archived_list
  ON saved_messages (workspace_id, user_id, status_changed_at DESC)
  WHERE status = 'archived';

CREATE INDEX IF NOT EXISTS idx_saved_messages_queue_ref
  ON saved_messages (reminder_queue_message_id)
  WHERE reminder_queue_message_id IS NOT NULL;
