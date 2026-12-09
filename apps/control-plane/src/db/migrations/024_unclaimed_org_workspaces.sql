ALTER TABLE workspace_registry ALTER COLUMN created_by_workos_user_id DROP NOT NULL;

ALTER TABLE workspace_registry ADD COLUMN org_key TEXT UNIQUE;
