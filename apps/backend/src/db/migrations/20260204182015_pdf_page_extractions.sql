
CREATE TABLE pdf_page_extractions (
    id TEXT PRIMARY KEY,
    attachment_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    page_number INTEGER NOT NULL,

    classification TEXT NOT NULL,

    raw_text TEXT,
    ocr_text TEXT,
    markdown_content TEXT,

    embedded_images JSONB,

    processing_status TEXT NOT NULL DEFAULT 'pending',
    error_message TEXT,

    search_vector tsvector GENERATED ALWAYS AS (
        to_tsvector('english',
            COALESCE(raw_text, '') || ' ' ||
            COALESCE(ocr_text, '') || ' ' ||
            COALESCE(markdown_content, '')
        )
    ) STORED,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    UNIQUE (attachment_id, page_number)
);

CREATE INDEX idx_pdf_page_extractions_attachment ON pdf_page_extractions (attachment_id);

CREATE INDEX idx_pdf_page_extractions_workspace ON pdf_page_extractions (workspace_id);

CREATE INDEX idx_pdf_page_extractions_pending
    ON pdf_page_extractions (attachment_id, processing_status)
    WHERE processing_status IN ('pending', 'processing');

CREATE INDEX idx_pdf_page_extractions_search ON pdf_page_extractions USING GIN (search_vector);
