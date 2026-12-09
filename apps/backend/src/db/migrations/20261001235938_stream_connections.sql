CREATE TABLE stream_connections (
    workspace_id TEXT NOT NULL,
    id TEXT NOT NULL,
    role TEXT NOT NULL,
    state TEXT NOT NULL,
    stream_id TEXT NOT NULL,
    remote_workspace_id TEXT,
    remote_workspace_name TEXT,
    partner_visibility TEXT,
    invited_by TEXT,
    accepted_by TEXT,
    expires_at TIMESTAMPTZ NOT NULL,
    revision INTEGER NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (workspace_id, id)
);

CREATE INDEX stream_connections_stream ON stream_connections (workspace_id, stream_id);
