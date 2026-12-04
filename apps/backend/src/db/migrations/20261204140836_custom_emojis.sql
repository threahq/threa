-- Workspace-uploaded image emoji, addressed as :name:. The name is the identity
-- messages and reactions store, so it is unique per workspace and immutable.

CREATE TABLE IF NOT EXISTS custom_emojis (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    name TEXT NOT NULL,
    created_by TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (workspace_id, name)
);
