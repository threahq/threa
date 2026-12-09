
CREATE INDEX idx_workspace_registry_workos_org
    ON workspace_registry (workos_organization_id)
    WHERE workos_organization_id IS NOT NULL;
