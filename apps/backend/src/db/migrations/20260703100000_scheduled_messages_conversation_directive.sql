
ALTER TABLE scheduled_messages ADD COLUMN IF NOT EXISTS conversation_directive JSONB;
