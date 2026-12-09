
ALTER TABLE agent_sessions
ADD COLUMN IF NOT EXISTS reflective_captured_at TIMESTAMPTZ;
