
ALTER TABLE workspace_invitations ADD COLUMN kind TEXT NOT NULL DEFAULT 'email';
ALTER TABLE workspace_invitations ADD COLUMN token_hash TEXT;
ALTER TABLE workspace_invitations ADD COLUMN note TEXT;

ALTER TABLE workspace_invitations ALTER COLUMN email DROP NOT NULL;

CREATE UNIQUE INDEX idx_workspace_invitations_token_hash
  ON workspace_invitations (token_hash) WHERE token_hash IS NOT NULL;

CREATE INDEX idx_workspace_invitations_workspace_kind
  ON workspace_invitations (workspace_id, kind, status);
