CREATE TABLE IF NOT EXISTS boundary_pending_messages (
    workspace_id TEXT NOT NULL,
    root_stream_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    queue_message_id TEXT NOT NULL,
    position BIGINT GENERATED ALWAYS AS IDENTITY,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT boundary_pending_messages_pkey PRIMARY KEY (workspace_id, message_id)
);

CREATE INDEX IF NOT EXISTS idx_boundary_pending_messages_line
    ON boundary_pending_messages (workspace_id, root_stream_id, position);
