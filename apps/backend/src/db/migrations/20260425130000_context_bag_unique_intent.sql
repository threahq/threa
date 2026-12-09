
CREATE UNIQUE INDEX IF NOT EXISTS idx_sca_stream_intent_unique
  ON stream_context_attachments (stream_id, intent);
