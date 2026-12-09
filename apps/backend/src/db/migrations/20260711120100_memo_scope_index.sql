CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_memos_scope_user
  ON memos (workspace_id, scope_user_id)
  WHERE scope = 'user';
