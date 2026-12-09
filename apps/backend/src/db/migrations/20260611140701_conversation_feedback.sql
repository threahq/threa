
CREATE TABLE IF NOT EXISTS conversation_feedback (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    stream_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    from_conversation_id TEXT,
    to_conversation_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_conversation_feedback_workspace_created
    ON conversation_feedback(workspace_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_conversation_feedback_stream
    ON conversation_feedback(workspace_id, stream_id);
