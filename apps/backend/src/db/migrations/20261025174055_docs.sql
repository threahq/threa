
CREATE TABLE IF NOT EXISTS docs (
    workspace_id TEXT NOT NULL,
    stream_id TEXT NOT NULL,
    update_seq INTEGER NOT NULL DEFAULT 0,
    body_markdown TEXT NOT NULL DEFAULT '',
    body_json JSONB NOT NULL DEFAULT '{"type":"doc","content":[]}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (workspace_id, stream_id)
);

CREATE TABLE IF NOT EXISTS doc_updates (
    workspace_id TEXT NOT NULL,
    doc_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    update BYTEA NOT NULL,
    actor_id TEXT NOT NULL,
    actor_type TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (workspace_id, doc_id, seq)
);

CREATE TABLE IF NOT EXISTS doc_snapshots (
    workspace_id TEXT NOT NULL,
    doc_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    state BYTEA NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (workspace_id, doc_id, seq)
);

CREATE TABLE IF NOT EXISTS doc_sections (
    workspace_id TEXT NOT NULL,
    doc_id TEXT NOT NULL,
    block_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    kind TEXT NOT NULL,
    markdown TEXT NOT NULL,
    content_json JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (workspace_id, doc_id, block_id)
);

CREATE INDEX IF NOT EXISTS doc_sections_position_idx ON doc_sections (workspace_id, doc_id, position);
