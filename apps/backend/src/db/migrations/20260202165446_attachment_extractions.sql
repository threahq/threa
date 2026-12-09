
CREATE TABLE attachment_extractions (
    id TEXT PRIMARY KEY,
    attachment_id TEXT NOT NULL UNIQUE,
    workspace_id TEXT NOT NULL,

    content_type TEXT NOT NULL,
    summary TEXT NOT NULL,
    full_text TEXT,

    structured_data JSONB,

    search_vector tsvector GENERATED ALWAYS AS (
        to_tsvector('english', COALESCE(summary, '') || ' ' || COALESCE(full_text, ''))
    ) STORED,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_attachment_extractions_attachment ON attachment_extractions (attachment_id);
CREATE INDEX idx_attachment_extractions_workspace ON attachment_extractions (workspace_id);
CREATE INDEX idx_attachment_extractions_type ON attachment_extractions (content_type);
CREATE INDEX idx_attachment_extractions_search ON attachment_extractions USING GIN (search_vector);

CREATE INDEX idx_attachments_processing_pending
    ON attachments (processing_status, created_at)
    WHERE processing_status = 'pending';
