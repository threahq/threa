
ALTER TABLE agent_sessions
ADD COLUMN IF NOT EXISTS callback_token_hash TEXT;

ALTER TABLE agent_sessions
ADD COLUMN IF NOT EXISTS reply_key_generation INTEGER;
