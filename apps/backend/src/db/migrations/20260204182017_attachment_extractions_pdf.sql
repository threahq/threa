
ALTER TABLE attachment_extractions ADD COLUMN source_type TEXT NOT NULL DEFAULT 'image';

ALTER TABLE attachment_extractions ADD COLUMN pdf_metadata JSONB;

CREATE INDEX idx_attachment_extractions_source_type ON attachment_extractions (source_type);
