
CREATE TABLE IF NOT EXISTS auth_log (
    id                  TEXT NOT NULL PRIMARY KEY,
    occurred_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    workos_event_id     TEXT,
    event_type          TEXT NOT NULL,
    workos_user_id      TEXT,
    email               TEXT,
    organization_id     TEXT,
    impersonator_email  TEXT,
    ip                  INET,
    user_agent          TEXT,
    outcome             TEXT NOT NULL,
    detail              JSONB,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS auth_log_workos_event_id_key
    ON auth_log (workos_event_id)
    WHERE workos_event_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS auth_log_occurred_at_idx ON auth_log (occurred_at);
CREATE INDEX IF NOT EXISTS auth_log_workos_user_id_idx ON auth_log (workos_user_id, occurred_at);
CREATE INDEX IF NOT EXISTS auth_log_email_idx ON auth_log (email, occurred_at);
