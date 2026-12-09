
CREATE TABLE IF NOT EXISTS platform_admin_access (
    workspace_id TEXT NOT NULL,
    workos_user_id TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (workspace_id, workos_user_id)
);
