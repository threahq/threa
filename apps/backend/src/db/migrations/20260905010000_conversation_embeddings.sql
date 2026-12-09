ALTER TABLE conversations
  ADD COLUMN embedding vector(1536),
  ADD COLUMN embedding_source_hash TEXT;

CREATE INDEX idx_conversations_embedding
  ON conversations USING hnsw (embedding vector_cosine_ops)
  WITH (m = 16, ef_construction = 64);
