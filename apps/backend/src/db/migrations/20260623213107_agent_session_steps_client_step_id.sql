ALTER TABLE agent_session_steps ADD COLUMN client_step_id TEXT;

CREATE UNIQUE INDEX agent_session_steps_client_step_id_key
  ON agent_session_steps (session_id, client_step_id)
  WHERE client_step_id IS NOT NULL;
