ALTER TABLE stream_members
    DROP COLUMN IF EXISTS last_read_event_id,
    DROP COLUMN IF EXISTS last_read_at;
