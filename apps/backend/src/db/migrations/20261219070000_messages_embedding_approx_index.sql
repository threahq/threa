CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_messages_embedding_approx
  ON messages USING hnsw ((subvector(embedding, 1, 512)::halfvec(512)) halfvec_cosine_ops)
  WITH (m = 16, ef_construction = 64);
