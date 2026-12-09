ALTER TABLE attachments ADD COLUMN uploaded_by TEXT;

UPDATE attachments a
SET uploaded_by = m.author_id
FROM messages m
WHERE a.message_id = m.id AND a.uploaded_by IS NULL;

CREATE INDEX idx_attachments_uploaded_by ON attachments (uploaded_by)
  WHERE uploaded_by IS NOT NULL;
