CREATE TABLE search_query_log (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  query TEXT NOT NULL,
  params JSONB NOT NULL,
  mode TEXT NOT NULL,
  ranking TEXT NOT NULL,
  result_ids JSONB NOT NULL,
  clicked_kind TEXT,
  clicked_id TEXT,
  clicked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_search_query_log_workspace_created
  ON search_query_log (workspace_id, created_at DESC);
