CREATE TABLE IF NOT EXISTS persona_config_drafts (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    created_by TEXT NOT NULL,
    patch JSONB NOT NULL,
    test_stream_id TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (workspace_id, agent_id, created_by)
);

CREATE INDEX IF NOT EXISTS idx_persona_config_drafts_test_stream
    ON persona_config_drafts (test_stream_id)
    WHERE test_stream_id IS NOT NULL;

CREATE OR REPLACE FUNCTION set_persona_config_drafts_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_persona_config_drafts_set_updated_at ON persona_config_drafts;

CREATE TRIGGER trg_persona_config_drafts_set_updated_at
BEFORE UPDATE ON persona_config_drafts
FOR EACH ROW
EXECUTE FUNCTION set_persona_config_drafts_updated_at();
