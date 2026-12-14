CREATE TABLE IF NOT EXISTS public_api_idempotency_keys (
  workspace_id TEXT NOT NULL,
  credential TEXT NOT NULL,
  key_hash TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  status TEXT NOT NULL,
  claim_token TEXT NOT NULL,
  response JSONB,
  claimed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (workspace_id, credential, key_hash)
);

CREATE INDEX IF NOT EXISTS idx_public_api_idempotency_keys_expires_at
  ON public_api_idempotency_keys (expires_at);

SELECT threa_enable_workspace_rls('public_api_idempotency_keys');
