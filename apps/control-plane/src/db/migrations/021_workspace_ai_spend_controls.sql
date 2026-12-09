
CREATE TABLE workspace_ai_spend_controls (
    workspace_id TEXT PRIMARY KEY,
    operator_ceiling_usd NUMERIC(10, 2) NOT NULL,
    operator_ai_disabled BOOLEAN NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
