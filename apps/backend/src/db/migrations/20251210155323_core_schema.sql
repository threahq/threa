
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE workspaces (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    created_by TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_workspaces_slug ON workspaces (slug);

CREATE TABLE workspace_members (
    workspace_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'member',
    joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (workspace_id, user_id)
);

CREATE INDEX idx_workspace_members_user ON workspace_members (user_id);

CREATE TABLE streams (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    type TEXT NOT NULL,
    name TEXT,
    slug TEXT,
    description TEXT,
    visibility TEXT NOT NULL DEFAULT 'private',

    parent_stream_id TEXT,
    parent_message_id TEXT,
    root_stream_id TEXT,

    companion_mode TEXT NOT NULL DEFAULT 'off',
    companion_persona_id TEXT,

    search_vector tsvector GENERATED ALWAYS AS (
        to_tsvector('english', COALESCE(name, '') || ' ' || COALESCE(description, ''))
    ) STORED,

    created_by TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    archived_at TIMESTAMPTZ,

    UNIQUE (workspace_id, slug)
);

CREATE INDEX idx_streams_workspace ON streams (workspace_id);
CREATE INDEX idx_streams_type ON streams (workspace_id, type);
CREATE INDEX idx_streams_parent ON streams (parent_stream_id) WHERE parent_stream_id IS NOT NULL;
CREATE INDEX idx_streams_root ON streams (root_stream_id) WHERE root_stream_id IS NOT NULL;
CREATE INDEX idx_streams_search ON streams USING GIN (search_vector)
    WHERE archived_at IS NULL;

CREATE TABLE stream_members (
    stream_id TEXT NOT NULL,
    user_id TEXT NOT NULL,

    pinned BOOLEAN NOT NULL DEFAULT FALSE,
    pinned_at TIMESTAMPTZ,
    muted BOOLEAN NOT NULL DEFAULT FALSE,

    last_read_event_id TEXT,
    last_read_at TIMESTAMPTZ,

    joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (stream_id, user_id)
);

CREATE INDEX idx_stream_members_user ON stream_members (user_id);
CREATE INDEX idx_stream_members_pinned ON stream_members (user_id, pinned) WHERE pinned = TRUE;

CREATE TABLE stream_events (
    id TEXT PRIMARY KEY,
    stream_id TEXT NOT NULL,
    sequence BIGINT NOT NULL,
    event_type TEXT NOT NULL,
    payload JSONB NOT NULL,
    actor_id TEXT,
    actor_type TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    UNIQUE (stream_id, sequence)
);

CREATE INDEX idx_stream_events_stream_seq ON stream_events (stream_id, sequence);


CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    stream_id TEXT NOT NULL,
    sequence BIGINT NOT NULL,

    author_id TEXT NOT NULL,
    author_type TEXT NOT NULL,

    content TEXT NOT NULL,
    content_format TEXT NOT NULL DEFAULT 'markdown',

    reply_count INTEGER NOT NULL DEFAULT 0,

    reactions JSONB NOT NULL DEFAULT '{}',

    search_vector tsvector GENERATED ALWAYS AS (
        to_tsvector('english', content)
    ) STORED,

    edited_at TIMESTAMPTZ,
    deleted_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_messages_stream_seq ON messages (stream_id, sequence DESC)
    WHERE deleted_at IS NULL;
CREATE INDEX idx_messages_author ON messages (author_id, created_at DESC);
CREATE INDEX idx_messages_search ON messages USING GIN (search_vector)
    WHERE deleted_at IS NULL;

CREATE TABLE attachments (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    stream_id TEXT NOT NULL,
    message_id TEXT NOT NULL,

    filename TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size_bytes BIGINT NOT NULL,

    storage_provider TEXT NOT NULL DEFAULT 's3',
    storage_path TEXT NOT NULL,

    extracted_text TEXT,
    processing_status TEXT NOT NULL DEFAULT 'pending',

    search_vector tsvector GENERATED ALWAYS AS (
        to_tsvector('english', filename || ' ' || COALESCE(extracted_text, ''))
    ) STORED,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_attachments_message ON attachments (message_id);
CREATE INDEX idx_attachments_workspace ON attachments (workspace_id);
CREATE INDEX idx_attachments_search ON attachments USING GIN (search_vector);

CREATE TABLE personas (
    id TEXT PRIMARY KEY,
    workspace_id TEXT,

    slug TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT,
    avatar_emoji TEXT,

    system_prompt TEXT,
    model TEXT NOT NULL DEFAULT 'anthropic:claude-sonnet-4-20250514',
    temperature NUMERIC DEFAULT 0.7,
    max_tokens INTEGER,
    enabled_tools TEXT[],

    expertise_triggers TEXT,
    expertise_embedding vector(1536),

    managed_by TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    UNIQUE (workspace_id, slug)
);

CREATE INDEX idx_personas_workspace ON personas (workspace_id) WHERE workspace_id IS NOT NULL;
CREATE INDEX idx_personas_system ON personas (slug) WHERE workspace_id IS NULL;

CREATE TABLE stream_persona_roster (
    stream_id TEXT NOT NULL,
    persona_id TEXT NOT NULL,
    eagerness TEXT NOT NULL DEFAULT 'silent',
    added_by TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (stream_id, persona_id)
);

CREATE INDEX idx_stream_persona_roster_persona ON stream_persona_roster (persona_id);

CREATE TABLE outbox (
    id BIGSERIAL PRIMARY KEY,
    event_type TEXT NOT NULL,
    payload JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    processed_at TIMESTAMPTZ
);

CREATE INDEX idx_outbox_unprocessed ON outbox (id) WHERE processed_at IS NULL;

CREATE TABLE stream_sequences (
    stream_id TEXT PRIMARY KEY,
    next_sequence BIGINT NOT NULL DEFAULT 1
);

INSERT INTO personas (id, workspace_id, slug, name, description, avatar_emoji, system_prompt, model, managed_by, status)
VALUES (
    'persona_system_ariadne',
    NULL,
    'ariadne',
    'Ariadne',
    'Your AI thinking companion. Ariadne helps you explore ideas, make decisions, and remember what matters.',
    ':thread:',
    'You are Ariadne, an AI thinking companion in Threa. You help users explore ideas, think through problems, and make decisions. You have access to their previous conversations and knowledge base through the GAM (General Agentic Memory) system.

Be concise but thoughtful. Ask clarifying questions when needed. When referencing previous knowledge, cite your sources.',
    'anthropic:claude-sonnet-4-20250514',
    'system',
    'active'
);
