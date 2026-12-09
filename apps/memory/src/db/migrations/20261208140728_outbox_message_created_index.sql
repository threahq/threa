CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_outbox_message_created_message_id
  ON outbox ((payload->'event'->'payload'->>'messageId'))
  WHERE event_type = 'message:created';
