DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indexrelid
    WHERE c.relname = 'idx_stream_events_ws_message_id'
      AND i.indrelid = 'stream_events'::regclass
      AND i.indisvalid
  ) THEN
    RAISE EXCEPTION 'idx_stream_events_ws_message_id is missing or invalid; rebuild it with REINDEX INDEX CONCURRENTLY, then restart. Refusing to drop idx_stream_events_message_id';
  END IF;
END
$$;
