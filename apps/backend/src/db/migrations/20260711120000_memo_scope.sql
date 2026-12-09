ALTER TABLE memos
ADD COLUMN IF NOT EXISTS scope TEXT NOT NULL DEFAULT 'workspace';

ALTER TABLE memos
ADD COLUMN IF NOT EXISTS scope_user_id TEXT;

ALTER TABLE memos
ADD CONSTRAINT memo_scope_owner CHECK (
    (scope = 'user' AND scope_user_id IS NOT NULL) OR
    (scope <> 'user' AND scope_user_id IS NULL)
) NOT VALID;

ALTER TABLE memos VALIDATE CONSTRAINT memo_scope_owner;
