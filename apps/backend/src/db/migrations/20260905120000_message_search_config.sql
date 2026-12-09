ALTER TABLE messages ADD COLUMN search_config TEXT;

CREATE FUNCTION message_search_config(name TEXT) RETURNS regconfig
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT ('pg_catalog.' || COALESCE(name, 'english'))::regconfig
$$;

SET LOCAL max_parallel_maintenance_workers = 0;
SET LOCAL maintenance_work_mem = '256MB';
ALTER TABLE messages ALTER COLUMN search_vector
  SET EXPRESSION AS (to_tsvector(message_search_config(search_config), content_markdown));
