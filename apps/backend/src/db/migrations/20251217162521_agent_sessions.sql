
CREATE TABLE agent_sessions (
    id TEXT PRIMARY KEY,
    stream_id TEXT NOT NULL,
    persona_id TEXT NOT NULL,
    trigger_message_id TEXT NOT NULL,

    status TEXT NOT NULL,
    current_step INTEGER NOT NULL DEFAULT 0,

    server_id TEXT,
    heartbeat_at TIMESTAMPTZ,

    response_message_id TEXT,
    error TEXT,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    completed_at TIMESTAMPTZ
);

CREATE INDEX idx_agent_sessions_stream ON agent_sessions (stream_id);

CREATE INDEX idx_agent_sessions_orphan
    ON agent_sessions (status, heartbeat_at)
    WHERE status = 'running';

CREATE TABLE agent_session_steps (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    step_number INTEGER NOT NULL,
    step_type TEXT NOT NULL,
    content JSONB,
    tokens_used INTEGER,
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    completed_at TIMESTAMPTZ,

    UNIQUE (session_id, step_number)
);

CREATE INDEX idx_agent_session_steps_session ON agent_session_steps (session_id, step_number);
