

UPDATE streams
SET parent_anchor_id = parent_message_id
WHERE type = 'thread' AND parent_anchor_id IS NULL AND parent_message_id IS NOT NULL;

UPDATE streams s
SET reply_count = stats.reply_count,
    last_reply_at = stats.last_reply_at
FROM (
  SELECT t.id AS stream_id,
         COUNT(m.id) AS reply_count,
         MAX(m.created_at) AS last_reply_at
  FROM streams t
  LEFT JOIN messages m ON m.stream_id = t.id AND m.deleted_at IS NULL
  WHERE t.type = 'thread'
  GROUP BY t.id
) stats
WHERE s.id = stats.stream_id;

DROP TRIGGER IF EXISTS sync_legacy_message_thread_projection ON messages;
DROP FUNCTION IF EXISTS sync_legacy_message_thread_projection();

