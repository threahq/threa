
CREATE TABLE outbox_listeners (
    listener_id TEXT PRIMARY KEY,
    last_processed_id BIGINT NOT NULL DEFAULT 0,
    last_processed_at TIMESTAMPTZ,

    retry_count INTEGER NOT NULL DEFAULT 0,
    retry_after TIMESTAMPTZ,
    last_error TEXT,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE outbox_dead_letters (
    id BIGSERIAL PRIMARY KEY,
    listener_id TEXT NOT NULL,
    outbox_event_id BIGINT NOT NULL,
    error TEXT,
    failed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_outbox_dead_letters_listener ON outbox_dead_letters (listener_id);

CREATE INDEX idx_outbox_id ON outbox (id);

INSERT INTO outbox_listeners (listener_id, last_processed_id, last_processed_at)
SELECT 'broadcast', COALESCE(MAX(id), 0), NOW()
FROM outbox;
