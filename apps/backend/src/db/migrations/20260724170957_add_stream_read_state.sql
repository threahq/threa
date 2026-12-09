CREATE TABLE IF NOT EXISTS stream_read_state (
    workspace_id       TEXT NOT NULL,
    stream_id          TEXT NOT NULL,
    user_id            TEXT NOT NULL,
    last_read_event_id TEXT,
    last_read_at       TIMESTAMPTZ,
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (stream_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_stream_read_state_workspace_user
    ON stream_read_state (workspace_id, user_id);

INSERT INTO stream_read_state (workspace_id, stream_id, user_id, last_read_event_id, last_read_at, updated_at)
SELECT s.workspace_id, sm.stream_id, sm.member_id, sm.last_read_event_id, sm.last_read_at, NOW()
FROM stream_members sm
JOIN streams s ON s.id = sm.stream_id
WHERE sm.last_read_event_id IS NOT NULL
ON CONFLICT DO NOTHING;
