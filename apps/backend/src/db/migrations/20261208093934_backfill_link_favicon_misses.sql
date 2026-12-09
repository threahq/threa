INSERT INTO queue_messages (id, queue_name, workspace_id, payload, process_after, inserted_at)
SELECT
  'queue_' || replace(gen_random_uuid()::text, '-', ''),
  'backfill.plan',
  w.id,
  jsonb_build_object('workspaceId', w.id, 'backfillName', 'link-favicons'),
  NOW() + INTERVAL '15 minutes',
  NOW()
FROM workspaces w
WHERE EXISTS (
  SELECT 1 FROM link_favicons lf
  WHERE lf.workspace_id = w.id AND lf.bytes IS NULL
);
