CREATE INDEX idx_ai_usage_workspace_user_created
ON ai_usage_records(workspace_id, user_id, created_at DESC);

ALTER TABLE ai_usage_records
ADD CONSTRAINT chk_ai_usage_origin CHECK (origin IN ('system', 'user'));
