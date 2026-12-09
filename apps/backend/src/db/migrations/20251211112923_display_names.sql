
ALTER TABLE streams RENAME COLUMN name TO display_name;

ALTER TABLE streams ADD COLUMN display_name_generated_at TIMESTAMPTZ;

ALTER TABLE streams DROP COLUMN search_vector;
ALTER TABLE streams ADD COLUMN search_vector tsvector GENERATED ALWAYS AS (
    to_tsvector('english', COALESCE(display_name, '') || ' ' || COALESCE(description, ''))
) STORED;

DROP INDEX IF EXISTS idx_streams_search;
CREATE INDEX idx_streams_search ON streams USING GIN (search_vector)
    WHERE archived_at IS NULL;
