ALTER TABLE scheduled_messages
ADD COLUMN IF NOT EXISTS consented_share_source_ids TEXT[] NOT NULL DEFAULT '{}';
