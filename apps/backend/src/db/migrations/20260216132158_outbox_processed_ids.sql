
ALTER TABLE outbox_listeners
  ADD COLUMN IF NOT EXISTS processed_ids JSONB NOT NULL DEFAULT '{}';
