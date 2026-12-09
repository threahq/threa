
CREATE TABLE cron_schedules (
    id TEXT PRIMARY KEY,
    queue_name TEXT NOT NULL,
    interval_seconds INTEGER NOT NULL,
    payload JSONB NOT NULL,

    workspace_id TEXT,

    next_tick_needed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    enabled BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX idx_cron_schedules_queue_workspace
    ON cron_schedules (queue_name, workspace_id)
    WHERE enabled = true;

CREATE INDEX idx_cron_schedules_next_tick
    ON cron_schedules (next_tick_needed_at)
    WHERE enabled = true;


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

CREATE INDEX idx_cron_ticks_execute
    ON cron_ticks (execute_at);

CREATE INDEX idx_cron_ticks_schedule
    ON cron_ticks (schedule_id, execute_at);

CREATE INDEX idx_cron_ticks_cleanup
    ON cron_ticks (leased_until)
    WHERE leased_until IS NOT NULL;
