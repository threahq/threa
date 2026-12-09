
CREATE TABLE memos (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,

    memo_type TEXT NOT NULL,
    source_message_id TEXT,
    source_conversation_id TEXT,

    title TEXT NOT NULL,
    abstract TEXT NOT NULL,
    key_points TEXT[] NOT NULL DEFAULT '{}',

    source_message_ids TEXT[] NOT NULL,
    participant_ids TEXT[] NOT NULL,

    knowledge_type TEXT NOT NULL,
    tags TEXT[] NOT NULL DEFAULT '{}',
    embedding vector(1536),

    parent_memo_id TEXT,

    status TEXT NOT NULL DEFAULT 'active',
    version INTEGER NOT NULL DEFAULT 1,
    revision_reason TEXT,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    archived_at TIMESTAMPTZ,

    CONSTRAINT memo_type_source CHECK (
        (memo_type = 'message' AND source_message_id IS NOT NULL) OR
        (memo_type = 'conversation' AND source_conversation_id IS NOT NULL)
    )
);

CREATE INDEX idx_memos_workspace ON memos (workspace_id);
CREATE INDEX idx_memos_type ON memos (workspace_id, memo_type);
CREATE INDEX idx_memos_source_message ON memos (source_message_id) WHERE source_message_id IS NOT NULL;
CREATE INDEX idx_memos_source_conversation ON memos (source_conversation_id) WHERE source_conversation_id IS NOT NULL;
CREATE INDEX idx_memos_status ON memos (workspace_id, status) WHERE status = 'active';
CREATE INDEX idx_memos_tags ON memos USING GIN (tags);
CREATE INDEX idx_memos_embedding ON memos USING hnsw (embedding vector_cosine_ops);
CREATE INDEX idx_memos_parent ON memos (parent_memo_id) WHERE parent_memo_id IS NOT NULL;

CREATE TABLE memo_pending_items (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    stream_id TEXT NOT NULL,
    item_type TEXT NOT NULL,
    item_id TEXT NOT NULL,
    queued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    processed_at TIMESTAMPTZ,

    UNIQUE (workspace_id, item_type, item_id)
);

CREATE INDEX idx_pending_unprocessed ON memo_pending_items (workspace_id, stream_id, queued_at)
    WHERE processed_at IS NULL;

CREATE TABLE memo_stream_state (
    workspace_id TEXT NOT NULL,
    stream_id TEXT NOT NULL,
    last_processed_at TIMESTAMPTZ,
    last_activity_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (workspace_id, stream_id)
);
