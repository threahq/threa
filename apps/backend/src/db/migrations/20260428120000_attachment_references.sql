
CREATE TABLE attachment_references (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    attachment_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    stream_id TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX attachment_references_pair_idx
    ON attachment_references (attachment_id, message_id);

INSERT INTO attachment_references (id, workspace_id, attachment_id, message_id, stream_id, created_at)
SELECT
    'aref_' || replace(gen_random_uuid()::text, '-', ''),
    workspace_id,
    id,
    message_id,
    stream_id,
    created_at
FROM attachments
WHERE message_id IS NOT NULL AND stream_id IS NOT NULL
ON CONFLICT (attachment_id, message_id) DO NOTHING;
