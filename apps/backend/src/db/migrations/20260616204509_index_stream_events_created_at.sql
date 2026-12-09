
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_stream_events_stream_created
    ON stream_events (stream_id, created_at)
    WHERE event_type IN ('message_created', 'companion_response');
