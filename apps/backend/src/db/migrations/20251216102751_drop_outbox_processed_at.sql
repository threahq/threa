
DROP INDEX IF EXISTS idx_outbox_unprocessed;

ALTER TABLE outbox DROP COLUMN IF EXISTS processed_at;
