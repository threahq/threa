UPDATE streams s
SET companion_mode = 'on'
WHERE s.companion_mode = 'off'
  AND EXISTS (SELECT 1 FROM e2e_streams e WHERE e.stream_id = s.id)
  AND EXISTS (
    SELECT 1 FROM e2e_stream_actors a
    WHERE a.stream_id = s.id AND a.kind = 'enclave'
  );
