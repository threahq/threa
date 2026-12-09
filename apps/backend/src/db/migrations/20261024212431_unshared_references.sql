
CREATE TABLE IF NOT EXISTS unshared_references (
    workspace_id TEXT NOT NULL,
    share_message_id TEXT NOT NULL,
    source_message_id TEXT NOT NULL,
    source_stream_id TEXT NOT NULL,
    flavor TEXT NOT NULL,
    created_by TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (workspace_id, share_message_id, source_message_id)
);

CREATE INDEX IF NOT EXISTS unshared_references_creator_idx ON unshared_references (workspace_id, created_by);
