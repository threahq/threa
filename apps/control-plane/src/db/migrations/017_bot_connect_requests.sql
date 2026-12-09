
CREATE TABLE bot_connect_requests (
    id                         TEXT PRIMARY KEY,
    device_code_hash           TEXT NOT NULL UNIQUE,
    user_code                  TEXT NOT NULL,
    client_id                  TEXT NOT NULL,
    status                     TEXT NOT NULL DEFAULT 'pending',
    requested_name             TEXT,
    requested_host             TEXT,
    approved_workspace_id      TEXT,
    approved_workspace_name    TEXT,
    approved_bot_id            TEXT,
    approved_bot_slug          TEXT,
    approved_scope             TEXT,
    approved_by_workos_user_id TEXT,
    api_key                    TEXT,
    created_at                 TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at                 TIMESTAMPTZ NOT NULL,
    approved_at                TIMESTAMPTZ,
    claimed_at                 TIMESTAMPTZ
);

CREATE UNIQUE INDEX uq_bot_connect_requests_pending_user_code
    ON bot_connect_requests (user_code)
    WHERE status = 'pending';

CREATE INDEX idx_bot_connect_requests_expires_at ON bot_connect_requests (expires_at);
