-- The other workspace's icon key, projected from control-plane snapshots beside its name.
-- Null shows the Threa logo.
ALTER TABLE stream_connections ADD COLUMN IF NOT EXISTS remote_workspace_icon_key TEXT;
