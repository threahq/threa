CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_stream_events_ws_message_seq
  ON stream_events (workspace_id, stream_id, sequence)
  WHERE event_type = 'message_created';
