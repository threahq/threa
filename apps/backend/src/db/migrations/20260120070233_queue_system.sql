
CREATE TABLE queue_messages (
    id TEXT PRIMARY KEY,
    queue_name TEXT NOT NULL,
    workspace_id TEXT NOT NULL,

    payload JSONB NOT NULL,

    process_after TIMESTAMPTZ NOT NULL,
    inserted_at TIMESTAMPTZ NOT NULL,

    claimed_at TIMESTAMPTZ,
    claimed_by TEXT,
    claimed_until TIMESTAMPTZ,
    claimed_count INTEGER NOT NULL DEFAULT 0,

    failed_count INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,

    dlq_at TIMESTAMPTZ,

    completed_at TIMESTAMPTZ
);

CREATE INDEX idx_queue_messages_available
    ON queue_messages (queue_name, workspace_id, process_after)
    WHERE dlq_at IS NULL
      AND completed_at IS NULL;

CREATE INDEX idx_queue_messages_dlq
    ON queue_messages (queue_name, workspace_id, dlq_at)
    WHERE dlq_at IS NOT NULL;

CREATE INDEX idx_queue_messages_cleanup_completed
    ON queue_messages (completed_at)
    WHERE completed_at IS NOT NULL;


CREATE TABLE queue_tokens (
    id TEXT PRIMARY KEY,
    queue_name TEXT NOT NULL,
    workspace_id TEXT NOT NULL,

    leased_at TIMESTAMPTZ NOT NULL,
    leased_by TEXT NOT NULL,
    leased_until TIMESTAMPTZ NOT NULL,

    next_process_after TIMESTAMPTZ NOT NULL,

    created_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX idx_queue_tokens_active
    ON queue_tokens (queue_name, workspace_id, leased_until);

CREATE INDEX idx_queue_tokens_cleanup
    ON queue_tokens (leased_until);
