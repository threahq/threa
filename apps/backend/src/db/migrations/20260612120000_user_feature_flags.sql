
CREATE TABLE user_feature_flags (
    workspace_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    flag_key TEXT NOT NULL,
    value TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (workspace_id, user_id, flag_key)
);
