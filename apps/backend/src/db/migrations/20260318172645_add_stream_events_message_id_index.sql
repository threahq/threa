
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_stream_events_message_id
  ON stream_events (stream_id, (payload->>'messageId'))
  WHERE event_type = 'message_created';
