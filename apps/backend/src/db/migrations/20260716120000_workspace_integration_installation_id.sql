
ALTER TABLE workspace_integrations ADD COLUMN IF NOT EXISTS installation_id TEXT;

CREATE INDEX IF NOT EXISTS workspace_integrations_provider_installation
    ON workspace_integrations (provider, installation_id);
