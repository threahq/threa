
CREATE TABLE enclave_runtimes (
  id TEXT PRIMARY KEY,
  instance_id TEXT NOT NULL,
  key_id TEXT NOT NULL,
  public_key BYTEA NOT NULL,
  instance_url TEXT NOT NULL,
  registered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX uq_enclave_runtimes_key_id
  ON enclave_runtimes (key_id);

CREATE INDEX idx_enclave_runtimes_live
  ON enclave_runtimes (last_seen_at DESC)
  WHERE revoked_at IS NULL;
