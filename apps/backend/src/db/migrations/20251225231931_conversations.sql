
CREATE TABLE conversations (
    id TEXT PRIMARY KEY,
    stream_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,

    message_ids TEXT[] NOT NULL DEFAULT '{}',

    participant_ids TEXT[] NOT NULL DEFAULT '{}',

    topic_summary TEXT,

    completeness_score INTEGER NOT NULL DEFAULT 1 CHECK (completeness_score BETWEEN 1 AND 7),

    confidence REAL NOT NULL DEFAULT 0.5 CHECK (confidence BETWEEN 0.0 AND 1.0),

    status TEXT NOT NULL DEFAULT 'active',

    parent_conversation_id TEXT,

    last_activity_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_conversations_stream ON conversations (stream_id);

CREATE INDEX idx_conversations_stream_active ON conversations (stream_id, status)
    WHERE status = 'active';

CREATE INDEX idx_conversations_workspace ON conversations (workspace_id);

CREATE INDEX idx_conversations_messages ON conversations USING GIN (message_ids);

CREATE INDEX idx_conversations_participants ON conversations USING GIN (participant_ids);

CREATE INDEX idx_conversations_parent ON conversations (parent_conversation_id)
    WHERE parent_conversation_id IS NOT NULL;

CREATE INDEX idx_conversations_stalled ON conversations (workspace_id, status, last_activity_at)
    WHERE status IN ('active', 'stalled');
