ALTER TABLE decision_requests ADD COLUMN IF NOT EXISTS requester_user_api_key_id TEXT;

CREATE INDEX IF NOT EXISTS idx_decision_requests_user_api_key
  ON decision_requests (workspace_id, requester_user_api_key_id)
  WHERE requester_user_api_key_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS agent_approvals (
  workspace_id TEXT NOT NULL,
  decision_request_id TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  request_sha256 TEXT NOT NULL,
  capability_hash TEXT,
  capability_expires_at TIMESTAMPTZ,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (workspace_id, decision_request_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_approvals_capability
  ON agent_approvals (workspace_id, capability_hash)
  WHERE capability_hash IS NOT NULL;

SELECT threa_enable_workspace_rls('agent_approvals');
