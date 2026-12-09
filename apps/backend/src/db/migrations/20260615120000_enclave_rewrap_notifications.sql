
CREATE TABLE IF NOT EXISTS enclave_rewrap_notifications (
  workspace_id TEXT NOT NULL,
  root_stream_id TEXT NOT NULL,
  last_socket_emit_at TIMESTAMPTZ,
  last_webpush_emit_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (workspace_id, root_stream_id)
);
