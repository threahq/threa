ALTER FUNCTION message_search_config(TEXT) RENAME TO text_search_config;

ALTER TABLE memos ADD COLUMN search_config TEXT;

ALTER TABLE attachment_extractions ADD COLUMN search_config TEXT;

SET LOCAL max_parallel_maintenance_workers = 0;
ALTER TABLE attachment_extractions ALTER COLUMN search_vector
  SET EXPRESSION AS (
    to_tsvector(text_search_config(search_config), COALESCE(summary, '') || ' ' || COALESCE(full_text, ''))
  );

ANALYZE attachment_extractions;
