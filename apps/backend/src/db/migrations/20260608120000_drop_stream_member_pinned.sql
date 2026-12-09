
DROP INDEX IF EXISTS idx_stream_members_pinned;

ALTER TABLE stream_members DROP COLUMN IF EXISTS pinned;
ALTER TABLE stream_members DROP COLUMN IF EXISTS pinned_at;
