CREATE TABLE stream_e2e_key_wraps (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  stream_id TEXT NOT NULL,
  key_generation INTEGER NOT NULL,
  recipient_key_id TEXT NOT NULL,
  recipient_kind TEXT NOT NULL,
  wrap_enc BYTEA NOT NULL,
  wrap_ct BYTEA NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX uq_stream_e2e_key_wraps_slot
  ON stream_e2e_key_wraps (workspace_id, stream_id, key_generation, recipient_key_id);

CREATE INDEX idx_stream_e2e_key_wraps_recipient
  ON stream_e2e_key_wraps (workspace_id, stream_id, recipient_key_id, key_generation DESC);

ALTER TABLE e2e_streams
  ADD COLUMN current_key_generation INTEGER NOT NULL DEFAULT 0;
