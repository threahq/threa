CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_memos_shared_root
  ON memos (workspace_id, shared_root_stream_id)
  WHERE shared_root_stream_id IS NOT NULL;
