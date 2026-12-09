ALTER TABLE agent_sessions
ADD COLUMN IF NOT EXISTS episode_summary TEXT;
