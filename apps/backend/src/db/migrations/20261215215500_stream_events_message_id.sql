SET LOCAL lock_timeout = '5s';

ALTER TABLE stream_events
  ADD COLUMN IF NOT EXISTS message_id TEXT GENERATED ALWAYS AS (payload->>'messageId') STORED;
