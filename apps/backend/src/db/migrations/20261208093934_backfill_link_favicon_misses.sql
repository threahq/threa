-- Re-run the link-favicons backfill for every workspace with a remembered favicon miss (INV-67): SVG-only icons,
-- refused before, are now drawn to PNG. The 15 minute delay lets old-code replicas cut over before a plan job is
-- claimed; an old plan would skip every host that already has a row.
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
