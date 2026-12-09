
CREATE TABLE IF NOT EXISTS enclave_invocations (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    stream_id TEXT NOT NULL,
    root_stream_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    triggered_by TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    claimed_by_key_id TEXT,
    claim_token TEXT,
    claim_expires_at TIMESTAMPTZ,
    session_id TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    error_message TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    completed_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_enclave_invocations_trigger
    ON enclave_invocations (workspace_id, message_id);

CREATE INDEX IF NOT EXISTS idx_enclave_invocations_claimable
    ON enclave_invocations (status, created_at)
    WHERE status IN ('pending', 'claimed');

CREATE INDEX IF NOT EXISTS idx_enclave_invocations_session
    ON enclave_invocations (session_id)
    WHERE session_id IS NOT NULL;

ALTER TABLE agent_sessions
    ADD COLUMN IF NOT EXISTS abort_requested_at TIMESTAMPTZ;

ALTER TABLE enclave_runtimes
    DROP COLUMN IF EXISTS instance_url;
