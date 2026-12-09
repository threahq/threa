
ALTER TABLE drafts
ADD COLUMN IF NOT EXISTS superseded_write_ids JSONB;
