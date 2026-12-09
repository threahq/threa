ALTER TABLE personas ADD COLUMN owner_user_id TEXT;

ALTER TABLE personas ADD CONSTRAINT personas_owner_user_id_shape CHECK (
    (managed_by <> 'user' AND owner_user_id IS NULL) OR
    (managed_by = 'user' AND owner_user_id IS NOT NULL)
);

ALTER TABLE personas DROP CONSTRAINT personas_workspace_id_slug_key;

CREATE UNIQUE INDEX personas_shared_slug_key
    ON personas (workspace_id, slug)
    WHERE managed_by <> 'user';

CREATE UNIQUE INDEX personas_personal_slug_key
    ON personas (workspace_id, owner_user_id, slug)
    WHERE managed_by = 'user';
