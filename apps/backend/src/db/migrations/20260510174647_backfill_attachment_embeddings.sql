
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
    'attachment.embed',
    workspace_id,
    jsonb_build_object(
        'attachmentId', attachment_id,
        'workspaceId', workspace_id
    ),
    NOW(),
    NOW()
FROM attachment_extractions
WHERE summary_embedding IS NULL
  AND content_type NOT IN ('photo', 'other')
  AND length(trim(summary)) >= 10;
