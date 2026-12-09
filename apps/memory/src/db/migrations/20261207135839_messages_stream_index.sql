CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_messages_workspace_stream ON messages (workspace_id, stream_id);
