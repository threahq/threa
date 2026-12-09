
CREATE TABLE pdf_processing_jobs (
    id TEXT PRIMARY KEY,
    attachment_id TEXT NOT NULL UNIQUE,
    workspace_id TEXT NOT NULL,

    total_pages INTEGER NOT NULL,
    pages_completed INTEGER NOT NULL DEFAULT 0,
    pages_failed INTEGER NOT NULL DEFAULT 0,

    status TEXT NOT NULL DEFAULT 'preparing',
    error_message TEXT,

    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    completed_at TIMESTAMPTZ,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_pdf_processing_jobs_attachment ON pdf_processing_jobs (attachment_id);

CREATE INDEX idx_pdf_processing_jobs_active
    ON pdf_processing_jobs (status, started_at)
    WHERE status NOT IN ('completed', 'failed');
