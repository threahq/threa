
ALTER TABLE e2e_stream_actors
  ADD COLUMN IF NOT EXISTS actor_id TEXT;

UPDATE e2e_stream_actors
  SET actor_id = kind
  WHERE actor_id IS NULL;

ALTER TABLE e2e_stream_actors
  DROP CONSTRAINT IF EXISTS e2e_stream_actors_pkey;

ALTER TABLE e2e_stream_actors
  ADD PRIMARY KEY (workspace_id, stream_id, kind, actor_id);
