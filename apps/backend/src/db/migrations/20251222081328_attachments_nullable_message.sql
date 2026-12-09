ALTER TABLE attachments ALTER COLUMN message_id DROP NOT NULL;

CREATE INDEX idx_attachments_unattached ON attachments (created_at)
  WHERE message_id IS NULL;
