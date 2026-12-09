ALTER TABLE agent_session_steps
  ADD COLUMN verification_status TEXT,
  ADD COLUMN verification_reason TEXT;
