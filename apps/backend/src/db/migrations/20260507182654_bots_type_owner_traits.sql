
ALTER TABLE bots ADD COLUMN type TEXT NOT NULL DEFAULT 'shared';
ALTER TABLE bots ADD COLUMN owner_user_id TEXT;
ALTER TABLE bots ADD COLUMN traits TEXT[] NOT NULL DEFAULT '{}';

CREATE INDEX idx_bots_workspace_owner
  ON bots (workspace_id, owner_user_id)
  WHERE owner_user_id IS NOT NULL;
