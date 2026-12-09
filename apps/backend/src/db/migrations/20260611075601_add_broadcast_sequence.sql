
BEGIN;

LOCK TABLE stream_sequences IN ACCESS EXCLUSIVE MODE;
LOCK TABLE stream_events IN ACCESS EXCLUSIVE MODE;

ALTER TABLE stream_events
ADD COLUMN IF NOT EXISTS broadcast_sequence BIGINT;

ALTER TABLE stream_sequences
ADD COLUMN IF NOT EXISTS next_broadcast_sequence BIGINT NOT NULL DEFAULT 1;

UPDATE stream_events e
SET broadcast_sequence = numbered.rn
FROM (
    SELECT id, row_number() OVER (PARTITION BY stream_id ORDER BY sequence) AS rn
    FROM stream_events
    WHERE event_type IN (
        'message_created',
        'member_joined',
        'member_added',
        'member_left',
        'agent_session:started',
        'agent_session:completed',
        'agent_session:failed',
        'agent_session:deleted',
        'messages:moved'
    )
) numbered
WHERE e.id = numbered.id
  AND e.broadcast_sequence IS NULL;

UPDATE stream_sequences ss
SET next_broadcast_sequence = GREATEST(ss.next_broadcast_sequence, agg.max_assigned + 1)
FROM (
    SELECT stream_id, MAX(broadcast_sequence) AS max_assigned
    FROM stream_events
    WHERE broadcast_sequence IS NOT NULL
    GROUP BY stream_id
) agg
WHERE ss.stream_id = agg.stream_id;

CREATE UNIQUE INDEX IF NOT EXISTS idx_stream_events_stream_broadcast_seq
    ON stream_events (stream_id, broadcast_sequence)
    WHERE broadcast_sequence IS NOT NULL;

COMMIT;
