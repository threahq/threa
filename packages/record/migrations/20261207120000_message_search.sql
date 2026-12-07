-- Message search for a host that is not Threa. schema-agreement.test.ts holds every column and the index equal to Threa's.
ALTER TABLE messages ADD COLUMN search_config TEXT;
ALTER TABLE messages ADD COLUMN search_vector tsvector
  GENERATED ALWAYS AS (to_tsvector(text_search_config(search_config), content_markdown)) STORED;
ALTER TABLE messages ADD COLUMN embedding vector(1536);
ALTER TABLE messages ADD COLUMN embedding_source_hash TEXT;
CREATE INDEX idx_messages_search ON messages USING GIN (search_vector) WHERE deleted_at IS NULL;
