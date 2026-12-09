
CREATE TABLE IF NOT EXISTS stream_member_message_reads (
  workspace_id TEXT NOT NULL,
  stream_id    TEXT NOT NULL,
  member_id    TEXT NOT NULL,
  message_id   TEXT NOT NULL,
  event_id     TEXT NOT NULL,
  sequence     BIGINT NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (stream_id, member_id, message_id)
);

CREATE INDEX IF NOT EXISTS idx_smmr_stream_member_sequence
  ON stream_member_message_reads (stream_id, member_id, sequence);

CREATE INDEX IF NOT EXISTS idx_smmr_stream_message
  ON stream_member_message_reads (stream_id, message_id);
