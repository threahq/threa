
ALTER TABLE agent_session_steps
    ADD COLUMN content_ciphertext TEXT;

ALTER TABLE agent_session_steps
    ADD COLUMN content_envelope JSONB;
