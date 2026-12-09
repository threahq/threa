ALTER TABLE streams ADD COLUMN origin_workspace_id TEXT;
ALTER TABLE users ADD COLUMN origin_workspace_id TEXT;

CREATE TABLE stream_connection_cursors (
    workspace_id TEXT NOT NULL,
    connection_id TEXT NOT NULL,
    stream_id TEXT NOT NULL,
    host_sequence BIGINT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (workspace_id, connection_id, stream_id)
);
