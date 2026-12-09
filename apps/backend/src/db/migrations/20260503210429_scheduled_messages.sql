
CREATE TABLE IF NOT EXISTS scheduled_messages (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  stream_id TEXT NOT NULL,
  parent_message_id TEXT,
  content_json JSONB NOT NULL,
  content_markdown TEXT NOT NULL,
  attachment_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  metadata JSONB,
  scheduled_for TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  sent_message_id TEXT,
  last_error TEXT,
  queue_message_id TEXT,
  edit_lock_owner_id TEXT,
  edit_lock_expires_at TIMESTAMPTZ,
  client_message_id TEXT,
  retry_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  status_changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_scheduled_messages_pending_list
  ON scheduled_messages (workspace_id, user_id, scheduled_for ASC)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_scheduled_messages_sent_list
  ON scheduled_messages (workspace_id, user_id, status_changed_at DESC)
  WHERE status = 'sent';

CREATE INDEX IF NOT EXISTS idx_scheduled_messages_failed_list
  ON scheduled_messages (workspace_id, user_id, status_changed_at DESC)
  WHERE status = 'failed';

CREATE INDEX IF NOT EXISTS idx_scheduled_messages_stream_pending
  ON scheduled_messages (workspace_id, stream_id, user_id, scheduled_for ASC)
  WHERE status = 'pending';

CREATE UNIQUE INDEX IF NOT EXISTS idx_scheduled_messages_client_id
  ON scheduled_messages (workspace_id, user_id, client_message_id)
  WHERE client_message_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_scheduled_messages_queue_ref
  ON scheduled_messages (workspace_id, queue_message_id)
  WHERE queue_message_id IS NOT NULL;
