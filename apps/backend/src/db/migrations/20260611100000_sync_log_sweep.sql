CREATE TABLE sync_log_sweep_state (
    singleton TEXT PRIMARY KEY DEFAULT 'sweep' CHECK (singleton = 'sweep'),
    swept_until TIMESTAMPTZ NOT NULL
);

CREATE INDEX idx_outbox_created_at ON outbox (created_at);
