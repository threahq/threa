
ALTER TABLE queue_messages ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;

DROP INDEX IF EXISTS idx_queue_messages_available;

CREATE INDEX idx_queue_messages_available
    ON queue_messages (queue_name, workspace_id, process_after)
    WHERE dlq_at IS NULL
      AND completed_at IS NULL
      AND cancelled_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_queue_messages_cleanup_cancelled
    ON queue_messages (cancelled_at)
    WHERE cancelled_at IS NOT NULL;
