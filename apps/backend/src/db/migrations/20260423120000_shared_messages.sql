
CREATE TABLE shared_messages (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    share_message_id TEXT NOT NULL,
    source_message_id TEXT NOT NULL,
    source_stream_id TEXT NOT NULL,
    target_stream_id TEXT NOT NULL,
    flavor TEXT NOT NULL,
    created_by TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX shared_messages_target_idx ON shared_messages (target_stream_id, share_message_id);
CREATE INDEX shared_messages_source_idx ON shared_messages (source_message_id);
CREATE INDEX shared_messages_workspace_idx ON shared_messages (workspace_id, created_at DESC);
