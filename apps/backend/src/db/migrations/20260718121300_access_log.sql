
CREATE TABLE IF NOT EXISTS access_log (
    id                    TEXT NOT NULL,
    workspace_id          TEXT,
    occurred_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    actor_type            TEXT NOT NULL,
    actor_id              TEXT NOT NULL,
    on_behalf_of_user_id  TEXT,
    auth_ref              TEXT,
    operation             TEXT NOT NULL,
    access_kind           TEXT NOT NULL,
    outcome               TEXT NOT NULL,
    subjects              JSONB,
    detail                JSONB,
    ip                    INET,
    user_agent            TEXT,
    request_id            TEXT,
    PRIMARY KEY (occurred_at, id)
) PARTITION BY RANGE (occurred_at);

CREATE INDEX IF NOT EXISTS idx_access_log_workspace_occurred
    ON access_log (workspace_id, occurred_at);

CREATE INDEX IF NOT EXISTS idx_access_log_actor_occurred
    ON access_log (actor_id, occurred_at);

CREATE INDEX IF NOT EXISTS idx_access_log_subjects
    ON access_log USING GIN (subjects jsonb_path_ops);

DO $$
DECLARE
    month_start DATE := date_trunc('month', now() AT TIME ZONE 'UTC')::date;
    i INT;
    lo DATE;
    hi DATE;
    part TEXT;
BEGIN
    FOR i IN 0..1 LOOP
        lo := month_start + (i || ' months')::interval;
        hi := lo + INTERVAL '1 month';
        part := format('access_log_%s', to_char(lo, 'YYYY_MM'));
        -- +00-anchored literals: boundaries are UTC regardless of session TimeZone.
        EXECUTE format(
            'CREATE TABLE IF NOT EXISTS %I PARTITION OF access_log FOR VALUES FROM (%L) TO (%L)',
            part,
            to_char(lo, 'YYYY-MM-DD') || ' 00:00:00+00',
            to_char(hi, 'YYYY-MM-DD') || ' 00:00:00+00'
        );
    END LOOP;
END $$;
