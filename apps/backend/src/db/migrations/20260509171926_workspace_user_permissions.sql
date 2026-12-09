
CREATE TABLE workspace_user_permissions (
    workspace_id TEXT NOT NULL,
    workos_user_id TEXT NOT NULL,
    role_slugs TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    status TEXT NOT NULL,
    last_event_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (workspace_id, workos_user_id)
);

CREATE INDEX workspace_user_permissions_user_idx
    ON workspace_user_permissions (workos_user_id);
