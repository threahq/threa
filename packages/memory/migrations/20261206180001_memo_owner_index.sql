-- Drives the owner filter on memo search and list ("what do I owe").
--
-- Standalone single-statement file so CONCURRENTLY works: the migration runner
-- runs a multi-statement file as one implicit transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_memos_owner
  ON memos (workspace_id, owner_user_id)
  WHERE owner_user_id IS NOT NULL;
