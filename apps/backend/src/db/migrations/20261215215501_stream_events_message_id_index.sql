CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_stream_events_ws_message_id
  ON stream_events (workspace_id, stream_id, message_id)
  WHERE event_type = 'message_created';
