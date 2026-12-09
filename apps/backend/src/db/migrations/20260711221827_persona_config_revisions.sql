CREATE TABLE IF NOT EXISTS persona_config_revisions (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    version INT NOT NULL,
    patch JSONB NOT NULL,
    created_by_kind TEXT NOT NULL,
    created_by_id TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_persona_config_revisions_agent
    ON persona_config_revisions (workspace_id, agent_id, version DESC);
