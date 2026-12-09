
ALTER TABLE workspace_members ADD COLUMN workos_user_id TEXT;
ALTER TABLE workspace_members ADD COLUMN email TEXT;

UPDATE workspace_members wm
SET workos_user_id = u.workos_user_id,
    email = u.email
FROM users u
WHERE wm.user_id = u.id;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM workspace_members
    WHERE workos_user_id IS NULL OR email IS NULL
  ) THEN
    RAISE EXCEPTION
      'workspace_members backfill left NULL workos_user_id/email rows; backfill legacy users data before migration';
  END IF;
END $$;

ALTER TABLE workspace_members ALTER COLUMN workos_user_id SET NOT NULL;
ALTER TABLE workspace_members ALTER COLUMN email SET NOT NULL;

ALTER TABLE workspace_members DROP CONSTRAINT workspace_members_pkey;
ALTER TABLE workspace_members ADD CONSTRAINT workspace_members_pkey PRIMARY KEY (id);
ALTER TABLE workspace_members
  ADD CONSTRAINT workspace_members_ws_workos_user_key UNIQUE (workspace_id, workos_user_id);

DROP INDEX IF EXISTS idx_workspace_members_user;
CREATE INDEX idx_workspace_members_workos_user ON workspace_members (workos_user_id);
CREATE INDEX idx_workspace_members_workspace_email ON workspace_members (workspace_id, email);
CREATE INDEX IF NOT EXISTS idx_workspace_members_name_trgm ON workspace_members USING GIN (name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_workspace_members_email_trgm ON workspace_members USING GIN (email gin_trgm_ops);

ALTER TABLE workspace_members DROP COLUMN user_id;
DROP TABLE users;
