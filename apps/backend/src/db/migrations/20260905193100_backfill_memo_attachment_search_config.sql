INSERT INTO queue_messages (id, queue_name, workspace_id, payload, process_after, inserted_at)
SELECT
  'queue_' || replace(gen_random_uuid()::text, '-', ''),
  'backfill.plan',
  w.id,
  jsonb_build_object('workspaceId', w.id, 'backfillName', b.name),
  NOW() + INTERVAL '15 minutes',
  NOW()
FROM workspaces w
CROSS JOIN (VALUES ('memo-search-config'), ('attachment-extraction-search-config')) AS b(name);
