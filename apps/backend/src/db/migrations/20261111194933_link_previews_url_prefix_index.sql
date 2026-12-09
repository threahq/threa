CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_link_previews_ws_url_prefix
  ON link_previews (workspace_id, normalized_url text_pattern_ops);
