
ALTER TABLE agent_sessions
ADD COLUMN IF NOT EXISTS response_validation_failed BOOLEAN NOT NULL DEFAULT FALSE;
