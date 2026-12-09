
ALTER TABLE messages RENAME COLUMN content TO content_markdown;

ALTER TABLE messages ADD COLUMN content_json JSONB;

UPDATE messages SET content_json = jsonb_build_object(
    'type', 'doc',
    'content', jsonb_build_array(
        jsonb_build_object(
            'type', 'paragraph',
            'content', jsonb_build_array(
                jsonb_build_object('type', 'text', 'text', content_markdown)
            )
        )
    )
) WHERE content_json IS NULL;

ALTER TABLE messages ALTER COLUMN content_json SET NOT NULL;

ALTER TABLE messages DROP COLUMN content_format;

ALTER TABLE messages DROP COLUMN search_vector;
ALTER TABLE messages ADD COLUMN search_vector tsvector GENERATED ALWAYS AS (
    to_tsvector('english', content_markdown)
) STORED;

DROP INDEX IF EXISTS idx_messages_search;
CREATE INDEX idx_messages_search ON messages USING GIN (search_vector)
    WHERE deleted_at IS NULL;

