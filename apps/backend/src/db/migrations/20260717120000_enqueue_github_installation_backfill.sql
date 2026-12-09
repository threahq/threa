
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
    wi.workspace_id,
    jsonb_build_object(
        'workspaceId', wi.workspace_id,
        'backfillName', 'github-installation-routes'
    ),
    NOW() + interval '10 minutes',
    NOW()
FROM (
    SELECT DISTINCT workspace_id
    FROM workspace_integrations
    WHERE provider = 'github'
) wi;
