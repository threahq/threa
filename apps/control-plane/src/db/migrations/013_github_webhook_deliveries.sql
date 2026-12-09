
CREATE TABLE github_webhook_deliveries (
    id TEXT PRIMARY KEY,
    delivery_guid TEXT NOT NULL UNIQUE,
    event_type TEXT NOT NULL,
    action TEXT,
    installation_id TEXT,
    repository_full_name TEXT,
    payload JSONB NOT NULL,
    matched_regions TEXT[] NOT NULL DEFAULT '{}',
    status TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_github_webhook_deliveries_installation
    ON github_webhook_deliveries (installation_id);
