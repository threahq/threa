
ALTER TABLE ai_usage_records
ADD COLUMN origin TEXT NOT NULL DEFAULT 'system';

CREATE INDEX idx_ai_usage_origin ON ai_usage_records(origin, workspace_id, created_at DESC);
