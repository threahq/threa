
ALTER TABLE attachment_extractions ADD COLUMN summary_embedding vector(1536);

CREATE INDEX idx_attachment_extractions_summary_embedding ON attachment_extractions
    USING hnsw (summary_embedding vector_cosine_ops)
    WITH (m = 16, ef_construction = 64);
