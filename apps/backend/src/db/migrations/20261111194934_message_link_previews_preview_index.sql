CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_message_link_previews_ws_preview
  ON message_link_previews (workspace_id, link_preview_id);
