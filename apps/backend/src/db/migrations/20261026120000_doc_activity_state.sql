
CREATE TABLE IF NOT EXISTS doc_activity_state (
    workspace_id TEXT NOT NULL,
    doc_id TEXT NOT NULL,
    folded_sequence BIGINT NOT NULL DEFAULT 0,
    block_ids TEXT[],
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (workspace_id, doc_id)
);
