-- The record contract for a host that is not Threa: only the columns memory reads. Threa never runs this set: its
-- legacy migrations own these tables, and schema-agreement.test.ts holds each column here equal to Threa's.

CREATE TABLE users (
    id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    timezone TEXT,
    locale TEXT,
    PRIMARY KEY (workspace_id, id)
);

CREATE TABLE streams (
    id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    type TEXT NOT NULL,
    root_stream_id TEXT,
    parent_stream_id TEXT,
    parent_anchor_id TEXT,
    display_name TEXT,
    slug TEXT,
    visibility TEXT NOT NULL DEFAULT 'private',
    memory_mode TEXT NOT NULL DEFAULT 'auto',
    created_by TEXT NOT NULL,
    archived_at TIMESTAMPTZ,
    reply_count INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (workspace_id, id)
);
CREATE UNIQUE INDEX idx_streams_thread_anchor_typed ON streams (workspace_id, parent_stream_id, parent_anchor_id)
    WHERE parent_anchor_id IS NOT NULL AND type = 'thread';

CREATE TABLE stream_members (
    workspace_id TEXT NOT NULL,
    stream_id TEXT NOT NULL,
    member_id TEXT NOT NULL,
    PRIMARY KEY (workspace_id, stream_id, member_id)
);

CREATE TABLE messages (
    id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    stream_id TEXT NOT NULL,
    sequence BIGINT NOT NULL,
    author_id TEXT NOT NULL,
    author_type TEXT NOT NULL,
    content_json JSONB NOT NULL,
    content_markdown TEXT NOT NULL,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    conversation_intent TEXT,
    edited_at TIMESTAMPTZ,
    deleted_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (workspace_id, id)
);
CREATE INDEX idx_messages_stream_seq ON messages (stream_id, sequence DESC) WHERE deleted_at IS NULL;

CREATE TABLE user_external_identities (
    workspace_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    external_team_id TEXT NOT NULL,
    external_user_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (workspace_id, provider, external_team_id, external_user_id)
);
