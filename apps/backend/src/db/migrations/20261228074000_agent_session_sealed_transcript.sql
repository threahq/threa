SET LOCAL lock_timeout = '5s';

ALTER TABLE agent_sessions
ADD COLUMN IF NOT EXISTS sealed_transcript_ciphertext BYTEA,
ADD COLUMN IF NOT EXISTS sealed_transcript_envelope JSONB;
