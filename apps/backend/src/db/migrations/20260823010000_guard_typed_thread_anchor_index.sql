DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indexrelid
    WHERE c.relname = 'idx_streams_thread_anchor_typed'
      AND i.indrelid = 'streams'::regclass
      AND i.indisvalid
      AND i.indisunique
      AND pg_get_expr(i.indpred, i.indrelid) LIKE '%thread%'
  ) THEN
    RAISE EXCEPTION 'idx_streams_thread_anchor_typed is missing, invalid or not the typed unique anchor index; refusing to drop idx_streams_thread_anchor';
  END IF;
END
$$;
