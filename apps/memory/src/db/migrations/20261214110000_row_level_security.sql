SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  CREATE ROLE threa_app NOLOGIN;
EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
END $$;

DO $$
BEGIN
  IF (SELECT rolbypassrls FROM pg_roles WHERE rolname = 'threa_app') THEN
    ALTER ROLE threa_app NOBYPASSRLS;
  END IF;
  IF NOT pg_has_role(current_user, 'threa_app', 'SET') THEN
    GRANT threa_app TO CURRENT_USER;
  END IF;
END $$;

GRANT USAGE ON SCHEMA public TO threa_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO threa_app;
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO threa_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO threa_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO threa_app;

CREATE OR REPLACE FUNCTION threa_enable_workspace_rls(target regclass) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', target);
  EXECUTE format('DROP POLICY IF EXISTS workspace_isolation ON %s', target);
  EXECUTE format(
    'CREATE POLICY workspace_isolation ON %s USING (workspace_id = current_setting(''app.workspace_id'', true)) WITH CHECK (workspace_id = current_setting(''app.workspace_id'', true))',
    target
  );
END $$;

DO $$
DECLARE
  rel regclass;
BEGIN
  FOR rel IN
    SELECT c.oid::regclass
    FROM pg_class c
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'workspace_id' AND NOT a.attisdropped
    WHERE c.relnamespace = 'public'::regnamespace
      AND c.relkind IN ('r', 'p')
      AND NOT c.relispartition
  LOOP
    PERFORM threa_enable_workspace_rls(rel);
  END LOOP;
END $$;
