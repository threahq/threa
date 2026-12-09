
CREATE TABLE workos_event_poller_state (
    name TEXT PRIMARY KEY,
    last_event_id TEXT,
    last_event_at TIMESTAMPTZ,
    last_backfill_at TIMESTAMPTZ,
    locked_until TIMESTAMPTZ,
    lock_run_id TEXT,
    retry_count INTEGER NOT NULL DEFAULT 0,
    retry_after TIMESTAMPTZ,
    last_error TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE workos_organization_memberships (
    workos_organization_id TEXT NOT NULL,
    workos_user_id TEXT NOT NULL,
    organization_membership_id TEXT NOT NULL,
    status TEXT NOT NULL,
    role_slugs TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    last_event_id TEXT,
    last_event_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (workos_organization_id, workos_user_id)
);

CREATE INDEX workos_org_memberships_user_idx
    ON workos_organization_memberships (workos_user_id);

CREATE INDEX workos_org_memberships_org_status_idx
    ON workos_organization_memberships (workos_organization_id, status);
