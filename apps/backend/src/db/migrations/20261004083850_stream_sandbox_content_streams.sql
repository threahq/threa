ALTER TABLE stream_sandboxes ADD COLUMN content_stream_ids TEXT[] NOT NULL DEFAULT '{}';
