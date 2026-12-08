-- Finds a deleted message's `message:created` outbox events for the ingest scrub, which runs inside the ingest
-- transaction under the workspace+source lock; without it the scrub scans and parses every message:created row.
--
-- Standalone single-statement file so CONCURRENTLY works: the migration runner runs a multi-statement file as one
-- implicit transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_outbox_message_created_message_id
  ON outbox ((payload->'event'->'payload'->>'messageId'))
  WHERE event_type = 'message:created';
