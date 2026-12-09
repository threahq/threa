
CREATE TABLE IF NOT EXISTS board_views (
    id                 TEXT PRIMARY KEY,
    workspace_id       TEXT NOT NULL,
    user_id            TEXT NOT NULL,
    name               TEXT NOT NULL,
    base_lens          TEXT NOT NULL,
    scope_stream_ids   TEXT[] NOT NULL DEFAULT '{}',
    scope_stream_types TEXT[] NOT NULL DEFAULT '{}',
    sort_order         INTEGER NOT NULL DEFAULT 0,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_board_views_user
    ON board_views (workspace_id, user_id, sort_order);
