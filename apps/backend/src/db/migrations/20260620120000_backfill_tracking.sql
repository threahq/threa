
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
