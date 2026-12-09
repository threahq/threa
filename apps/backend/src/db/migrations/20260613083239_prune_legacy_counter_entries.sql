
DELETE FROM sync_log
WHERE
  (event_type = 'stream:activity'
    AND jsonb_typeof(payload -> 'messageOrdinal') IS DISTINCT FROM 'number')
  OR (event_type = 'stream:read'
    AND jsonb_typeof(payload -> 'lastReadOrdinal') IS DISTINCT FROM 'number')
  OR (event_type = 'stream:read_all'
    AND jsonb_typeof(payload -> 'reads') IS DISTINCT FROM 'array')
  OR (event_type = 'activity:created'
    AND (jsonb_typeof(payload -> 'counts' -> 'mentionCount') IS DISTINCT FROM 'number'
      OR jsonb_typeof(payload -> 'counts' -> 'activityCount') IS DISTINCT FROM 'number'));
