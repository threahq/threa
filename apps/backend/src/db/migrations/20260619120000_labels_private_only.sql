
DROP INDEX IF EXISTS uq_labels_workspace_public_slug;
DROP INDEX IF EXISTS uq_labels_workspace_private_owner_slug;
DROP INDEX IF EXISTS idx_labels_workspace_visibility;

ALTER TABLE labels DROP COLUMN visibility;

CREATE UNIQUE INDEX uq_labels_workspace_owner_slug
  ON labels (workspace_id, creator_user_id, slug)
  WHERE archived_at IS NULL;

DROP TABLE IF EXISTS label_members;
