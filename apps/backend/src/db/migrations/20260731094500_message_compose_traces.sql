CREATE TABLE message_compose_traces (
  message_id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  stream_id TEXT NOT NULL,
  horizon_stream_id TEXT NOT NULL,
  opened_at TIMESTAMPTZ NOT NULL,
  opened_at_sequence BIGINT,
  sent_at_sequence BIGINT,
  resumed_draft BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_message_compose_traces_workspace_stream
  ON message_compose_traces (workspace_id, stream_id, created_at DESC);
