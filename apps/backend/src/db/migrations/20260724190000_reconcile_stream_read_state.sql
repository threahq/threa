
INSERT INTO stream_read_state (workspace_id, stream_id, user_id, last_read_event_id, last_read_at, updated_at)
SELECT s.workspace_id, sm.stream_id, sm.member_id, sm.last_read_event_id, sm.last_read_at, NOW()
FROM stream_members sm
JOIN streams s ON s.id = sm.stream_id
WHERE sm.last_read_event_id IS NOT NULL
ON CONFLICT (stream_id, user_id) DO UPDATE
SET last_read_event_id = EXCLUDED.last_read_event_id,
    last_read_at = EXCLUDED.last_read_at,
    updated_at = NOW()
WHERE COALESCE(
    (SELECT mem_ev.sequence FROM stream_events mem_ev
       WHERE mem_ev.id = EXCLUDED.last_read_event_id AND mem_ev.stream_id = EXCLUDED.stream_id),
    0
  ) > COALESCE(
    (SELECT cur_ev.sequence FROM stream_events cur_ev
       WHERE cur_ev.id = stream_read_state.last_read_event_id AND cur_ev.stream_id = stream_read_state.stream_id),
    0
  );
