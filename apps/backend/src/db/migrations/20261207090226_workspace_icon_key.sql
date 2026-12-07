-- The workspace's square icon, as the S3 key base of its processed files
-- (avatars/{workspaceId}/workspace/{timestamp}). Null shows the Threa logo.
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS icon_key TEXT;
