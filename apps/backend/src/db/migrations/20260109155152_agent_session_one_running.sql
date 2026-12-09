
CREATE UNIQUE INDEX idx_agent_sessions_one_running_per_stream
    ON agent_sessions (stream_id)
    WHERE status = 'running';
