CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_delegated_tasks_workspace_status_changed
  ON delegated_tasks (workspace_id, status_changed_at DESC, id DESC);
