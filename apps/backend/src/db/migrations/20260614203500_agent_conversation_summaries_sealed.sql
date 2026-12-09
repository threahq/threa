
ALTER TABLE agent_conversation_summaries
    ADD COLUMN IF NOT EXISTS summary_ciphertext BYTEA,
    ADD COLUMN IF NOT EXISTS summary_envelope JSONB,
    ADD COLUMN IF NOT EXISTS key_generation INTEGER;

ALTER TABLE agent_conversation_summaries
    ALTER COLUMN summary DROP NOT NULL;
