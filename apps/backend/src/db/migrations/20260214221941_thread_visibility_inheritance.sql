
UPDATE streams
SET visibility = root.visibility
FROM streams AS root
WHERE streams.type = 'thread'
  AND streams.root_stream_id IS NOT NULL
  AND root.id = streams.root_stream_id
  AND streams.visibility != root.visibility;
