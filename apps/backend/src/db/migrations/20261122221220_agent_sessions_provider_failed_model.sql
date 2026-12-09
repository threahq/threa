
ALTER TABLE agent_sessions
ADD COLUMN IF NOT EXISTS provider_failed_model TEXT;
