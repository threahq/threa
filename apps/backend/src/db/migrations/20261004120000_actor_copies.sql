CREATE TABLE actor_copies (
    workspace_id TEXT NOT NULL,
    id TEXT NOT NULL,
    origin_workspace_id TEXT NOT NULL,
    name TEXT NOT NULL,
    avatar_emoji TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (workspace_id, id)
);
