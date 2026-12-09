ALTER TABLE sandbox_session_tokens ADD COLUMN read_stream_ids TEXT[] NOT NULL DEFAULT '{}';
