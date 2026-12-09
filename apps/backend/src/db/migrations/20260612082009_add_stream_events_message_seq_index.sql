
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_stream_events_message_seq
  ON stream_events (stream_id, sequence)
  WHERE event_type = 'message_created';
