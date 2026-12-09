
INSERT INTO queue_messages (
    id,
    queue_name,
    workspace_id,
    payload,
    process_after,
    inserted_at
)
SELECT
    'queue_' || replace(gen_random_uuid()::text, '-', ''),
    'backfill.plan',
    w.id,
    jsonb_build_object(
        'workspaceId', w.id,
        'backfillName', 'stream-context-index'
    ),
    NOW() + INTERVAL '15 minutes',
    NOW()
FROM workspaces w
WHERE EXISTS (
    SELECT 1 FROM streams s WHERE s.workspace_id = w.id AND s.type = 'doc'
);
