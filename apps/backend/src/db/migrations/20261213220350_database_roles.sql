DO $$
BEGIN
  CREATE ROLE threa_app NOLOGIN;
EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
END $$;

DO $$
BEGIN
  CREATE ROLE threa_system NOLOGIN BYPASSRLS;
EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
END $$;

ALTER ROLE threa_app NOBYPASSRLS;
ALTER ROLE threa_system BYPASSRLS;

GRANT pg_read_all_stats TO threa_app, threa_system;

GRANT USAGE ON SCHEMA public TO threa_app, threa_system;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO threa_app, threa_system;
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO threa_app, threa_system;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO threa_app, threa_system;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO threa_app, threa_system;
