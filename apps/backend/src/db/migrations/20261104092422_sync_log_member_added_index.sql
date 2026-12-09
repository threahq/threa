CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_sync_log_member_added
  ON sync_log (workspace_id)
  WHERE event_type = 'stream:member_added';
