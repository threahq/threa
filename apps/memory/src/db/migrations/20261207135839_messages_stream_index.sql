-- Finds every message of a stream, deleted ones included, for a container purge; idx_messages_stream_seq skips the
-- deleted ones.
--
-- Standalone single-statement file so CONCURRENTLY works: the migration runner runs a multi-statement file as one
-- implicit transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_messages_workspace_stream ON messages (workspace_id, stream_id);
