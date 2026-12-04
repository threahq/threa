-- Multipart transport for reserved uploads: the part size chosen at reserve
-- time (NULL = single-request upload) and the S3 multipart upload id, created
-- lazily on the first part-signing call.

ALTER TABLE attachment_uploads
ADD COLUMN IF NOT EXISTS multipart_part_size_bytes BIGINT;

ALTER TABLE attachment_uploads
ADD COLUMN IF NOT EXISTS multipart_upload_id TEXT;
