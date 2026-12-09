
ALTER TABLE agent_sessions
    ADD COLUMN last_seen_sequence BIGINT;

CREATE INDEX idx_agent_sessions_stream_created
    ON agent_sessions (stream_id, created_at DESC);
