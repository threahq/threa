
CREATE TABLE feature_flag_overrides (
    workspace_id TEXT NOT NULL,
    workos_user_id TEXT NOT NULL,
    flag_key TEXT NOT NULL,
    value TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (workspace_id, workos_user_id, flag_key)
);
