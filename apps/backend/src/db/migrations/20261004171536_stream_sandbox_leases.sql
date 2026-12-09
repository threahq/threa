CREATE TABLE stream_sandbox_leases (
  workspace_id TEXT NOT NULL,
  stream_id TEXT NOT NULL,
  lease_id TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (workspace_id, stream_id)
);
