
CREATE TABLE IF NOT EXISTS board_hidden_conversations (
    workspace_id    TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    user_id         TEXT NOT NULL,
    hidden_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (conversation_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_board_hidden_conversations_user
    ON board_hidden_conversations (workspace_id, user_id);

CREATE TABLE IF NOT EXISTS board_muted_streams (
    workspace_id TEXT NOT NULL,
    stream_id    TEXT NOT NULL,
    user_id      TEXT NOT NULL,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (stream_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_board_muted_streams_user
    ON board_muted_streams (workspace_id, user_id);
