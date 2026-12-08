-- Platform tables for a host that is not Threa. Threa never runs this set: its legacy migrations own these tables,
-- and schema-agreement.test.ts holds the two equal.

CREATE TABLE outbox (
    id BIGSERIAL PRIMARY KEY,
    event_type TEXT NOT NULL,
    payload JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_outbox_id ON outbox (id);
CREATE INDEX idx_outbox_created_at ON outbox (created_at);
CREATE INDEX idx_outbox_retention_cutoff ON outbox (created_at, id);

CREATE TABLE outbox_listeners (
    listener_id TEXT PRIMARY KEY,
    last_processed_id BIGINT NOT NULL DEFAULT 0,
    last_processed_at TIMESTAMPTZ,
    retry_count INTEGER NOT NULL DEFAULT 0,
    retry_after TIMESTAMPTZ,
    last_error TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    locked_until TIMESTAMPTZ,
    lock_run_id TEXT,
    processed_ids JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX idx_outbox_listeners_lock ON outbox_listeners (listener_id, locked_until);

CREATE TABLE outbox_dead_letters (
    id BIGSERIAL PRIMARY KEY,
    listener_id TEXT NOT NULL,
    outbox_event_id BIGINT NOT NULL,
    error TEXT,
    failed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_outbox_dead_letters_listener ON outbox_dead_letters (listener_id);

CREATE TABLE queue_messages (
    id TEXT PRIMARY KEY,
    queue_name TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    payload JSONB NOT NULL,
    process_after TIMESTAMPTZ,
    inserted_at TIMESTAMPTZ NOT NULL,
    claimed_at TIMESTAMPTZ,
    claimed_by TEXT,
    claimed_until TIMESTAMPTZ,
    claimed_count INTEGER NOT NULL DEFAULT 0,
    failed_count INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    dlq_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    cancelled_at TIMESTAMPTZ
);
CREATE INDEX idx_queue_messages_available ON queue_messages (queue_name, workspace_id, process_after)
    WHERE dlq_at IS NULL AND completed_at IS NULL AND cancelled_at IS NULL;
CREATE INDEX idx_queue_messages_dlq ON queue_messages (queue_name, workspace_id, dlq_at) WHERE dlq_at IS NOT NULL;
CREATE INDEX idx_queue_messages_cleanup_completed ON queue_messages (completed_at) WHERE completed_at IS NOT NULL;
CREATE INDEX idx_queue_messages_cleanup_cancelled ON queue_messages (cancelled_at) WHERE cancelled_at IS NOT NULL;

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
CREATE INDEX idx_queue_tokens_active ON queue_tokens (queue_name, workspace_id, leased_until);
CREATE INDEX idx_queue_tokens_cleanup ON queue_tokens (leased_until);

CREATE TABLE cron_schedules (
    id TEXT PRIMARY KEY,
    queue_name TEXT NOT NULL,
    interval_seconds INTEGER NOT NULL,
    payload JSONB NOT NULL,
    workspace_id TEXT,
    next_tick_needed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT cron_schedules_queue_workspace_key UNIQUE NULLS NOT DISTINCT (queue_name, workspace_id)
);
CREATE INDEX idx_cron_schedules_next_tick ON cron_schedules (next_tick_needed_at) WHERE enabled = TRUE;

CREATE TABLE cron_ticks (
    id TEXT PRIMARY KEY,
    schedule_id TEXT NOT NULL,
    queue_name TEXT NOT NULL,
    payload JSONB NOT NULL,
    workspace_id TEXT,
    execute_at TIMESTAMPTZ NOT NULL,
    leased_at TIMESTAMPTZ,
    leased_by TEXT,
    leased_until TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL,
    CONSTRAINT unique_schedule_execution UNIQUE (schedule_id, execute_at)
);
CREATE INDEX idx_cron_ticks_execute ON cron_ticks (execute_at);
CREATE INDEX idx_cron_ticks_schedule ON cron_ticks (schedule_id, execute_at);
CREATE INDEX idx_cron_ticks_cleanup ON cron_ticks (leased_until) WHERE leased_until IS NOT NULL;

CREATE TABLE batch_operation_leases (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    operation_type TEXT NOT NULL,
    payload JSONB NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    consumed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_batch_operation_leases_lookup ON batch_operation_leases (workspace_id, user_id, operation_type, expires_at)
    WHERE consumed_at IS NULL;

CREATE TABLE backfill_runs (
    id TEXT PRIMARY KEY,
    backfill_name TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'planning',
    total_chunks INTEGER NOT NULL DEFAULT 0,
    chunks_completed INTEGER NOT NULL DEFAULT 0,
    chunks_failed INTEGER NOT NULL DEFAULT 0,
    items_processed INTEGER NOT NULL DEFAULT 0,
    params JSONB,
    error TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    completed_at TIMESTAMPTZ,
    UNIQUE (backfill_name, workspace_id)
);

CREATE TABLE backfill_chunks (
    run_id TEXT NOT NULL,
    chunk_index INTEGER NOT NULL,
    processed INTEGER NOT NULL DEFAULT 0,
    completed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (run_id, chunk_index)
);
