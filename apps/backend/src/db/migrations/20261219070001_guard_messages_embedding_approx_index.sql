DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indexrelid
    WHERE c.relname = 'idx_messages_embedding_approx'
      AND i.indrelid = 'messages'::regclass
      AND i.indisvalid
  ) THEN
    RAISE EXCEPTION 'idx_messages_embedding_approx is missing or invalid; rebuild it with REINDEX INDEX CONCURRENTLY idx_messages_embedding_approx, then restart';
  END IF;
END
$$;
