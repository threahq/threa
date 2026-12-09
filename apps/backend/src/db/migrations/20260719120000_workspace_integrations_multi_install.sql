
CREATE UNIQUE INDEX IF NOT EXISTS workspace_integrations_workspace_provider_installation
    ON workspace_integrations (workspace_id, provider, installation_id)
    WHERE installation_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS workspace_integrations_workspace_provider_no_installation
    ON workspace_integrations (workspace_id, provider)
    WHERE installation_id IS NULL;

DROP INDEX IF EXISTS workspace_integrations_workspace_provider;
