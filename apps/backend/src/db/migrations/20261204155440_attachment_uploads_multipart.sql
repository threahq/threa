
ALTER TABLE attachment_uploads
ADD COLUMN IF NOT EXISTS multipart_part_size_bytes BIGINT;

ALTER TABLE attachment_uploads
ADD COLUMN IF NOT EXISTS multipart_upload_id TEXT;
