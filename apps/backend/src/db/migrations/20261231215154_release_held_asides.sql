UPDATE stream_read_state AS rs
SET inbox_held = false, inbox_floor_event_id = NULL, updated_at = NOW()
FROM streams AS s
WHERE s.workspace_id = rs.workspace_id
  AND s.id = rs.stream_id
  AND s.type = 'aside'
  AND rs.inbox_held;
