
CREATE TABLE integration_routes (
    id TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    external_id TEXT NOT NULL,
    region TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (provider, external_id, workspace_id)
);

CREATE INDEX idx_integration_routes_provider_external
    ON integration_routes (provider, external_id);
