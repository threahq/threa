CREATE TABLE sync_log (
    workspace_id TEXT NOT NULL,
    sync_id BIGINT NOT NULL,
    outbox_event_id BIGINT NOT NULL,
    event_type TEXT NOT NULL,
    groups TEXT[] NOT NULL,
    payload JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (workspace_id, sync_id)
);

CREATE UNIQUE INDEX idx_sync_log_outbox_event ON sync_log (outbox_event_id);

CREATE INDEX idx_sync_log_groups ON sync_log USING GIN (groups);

CREATE TABLE workspace_sync_sequences (
    workspace_id TEXT PRIMARY KEY,
    next_sequence BIGINT NOT NULL DEFAULT 1
);
