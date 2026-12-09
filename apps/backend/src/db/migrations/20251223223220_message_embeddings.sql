
ALTER TABLE messages ADD COLUMN embedding vector(1536);

CREATE INDEX idx_messages_embedding ON messages
    USING hnsw (embedding vector_cosine_ops)
    WITH (m = 16, ef_construction = 64);
