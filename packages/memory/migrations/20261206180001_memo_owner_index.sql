CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_memos_owner
  ON memos (workspace_id, owner_user_id)
  WHERE owner_user_id IS NOT NULL;
