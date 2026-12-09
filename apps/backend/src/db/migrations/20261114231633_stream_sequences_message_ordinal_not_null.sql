
BEGIN;

SET LOCAL lock_timeout = '5s';

LOCK TABLE stream_sequences IN ACCESS EXCLUSIVE MODE;

UPDATE stream_sequences q
SET message_ordinal = (
    SELECT COUNT(*)
    FROM stream_events e
    WHERE e.workspace_id = q.workspace_id
      AND e.stream_id = q.stream_id
      AND e.event_type = 'message_created'
)
WHERE q.message_ordinal IS NULL;

ALTER TABLE stream_sequences ALTER COLUMN message_ordinal SET NOT NULL;

COMMIT;
