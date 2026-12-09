CREATE TABLE sync_log_retention_state (
    workspace_id TEXT PRIMARY KEY,
    retained_from BIGINT NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_sync_log_workspace_created_at ON sync_log (workspace_id, created_at);
