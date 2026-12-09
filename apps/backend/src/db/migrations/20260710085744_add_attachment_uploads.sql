
CREATE TABLE IF NOT EXISTS attachment_uploads (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    attachment_id TEXT NOT NULL UNIQUE,
    uploaded_by TEXT NOT NULL,
    status TEXT NOT NULL,
    expected_size_bytes BIGINT NOT NULL,
    error_code TEXT,
    error_message TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_attachment_uploads_status_updated
    ON attachment_uploads (status, updated_at);

CREATE INDEX IF NOT EXISTS idx_attachment_uploads_workspace
    ON attachment_uploads (workspace_id);
