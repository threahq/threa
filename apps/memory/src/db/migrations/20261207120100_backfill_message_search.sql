-- Enqueue the message search-config and embedding backfills for every workspace with messages (INV-67).
-- The 15 minute delay lets old-code replicas cut over before a plan job is claimed: a replica without the
-- registered definitions would dead-letter it. There is no workspaces table here, and a workspace with no
-- messages has nothing to backfill.
INSERT INTO queue_messages (id, queue_name, workspace_id, payload, process_after, inserted_at)
SELECT
  'queue_' || replace(gen_random_uuid()::text, '-', ''),
  'backfill.plan',
  w.workspace_id,
  jsonb_build_object('workspaceId', w.workspace_id, 'backfillName', b.name),
  NOW() + INTERVAL '15 minutes',
  NOW()
FROM (SELECT DISTINCT workspace_id FROM messages) w
CROSS JOIN (VALUES ('message-search-config'), ('message-embeddings-context')) AS b(name);
