CREATE TABLE IF NOT EXISTS doc_mention_state (
    workspace_id TEXT NOT NULL,
    doc_id TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    settled_sequence BIGINT NOT NULL DEFAULT 0,
    last_block_ids TEXT[],
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (workspace_id, doc_id, actor_id)
);

CREATE TABLE IF NOT EXISTS doc_mention_notifications (
    workspace_id TEXT NOT NULL,
    doc_id TEXT NOT NULL,
    block_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (workspace_id, doc_id, block_id, user_id)
);

INSERT INTO doc_mention_notifications (workspace_id, doc_id, block_id, user_id, actor_id)
SELECT DISTINCT ds.workspace_id, ds.doc_id, ds.block_id, mention.id #>> '{}', 'system'
FROM doc_sections ds
CROSS JOIN LATERAL jsonb_path_query(ds.content_json, 'lax $.** ? (@.type == "mention").attrs.id') AS mention(id)
WHERE jsonb_typeof(mention.id) = 'string' AND mention.id #>> '{}' LIKE 'usr\_%'
ON CONFLICT DO NOTHING;
