
CREATE UNIQUE INDEX IF NOT EXISTS idx_streams_system_per_member
ON streams (workspace_id, created_by)
WHERE type = 'system';
