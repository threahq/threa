ALTER TABLE attachments ALTER COLUMN stream_id DROP NOT NULL;

DROP INDEX IF EXISTS idx_attachments_unattached;
CREATE INDEX idx_attachments_unattached ON attachments (workspace_id, created_at)
  WHERE message_id IS NULL;
