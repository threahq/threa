
ALTER TABLE agent_session_steps
    ADD COLUMN sources JSONB;

ALTER TABLE agent_sessions
    ADD COLUMN current_step_type TEXT;
