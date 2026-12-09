
CREATE TABLE IF NOT EXISTS drafts (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  scope TEXT NOT NULL,
  root_stream_id TEXT,
  content_json JSONB,
  content_markdown TEXT,
  attachment_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  command JSONB,
  context_refs JSONB,
  ciphertext TEXT,
  envelope JSONB,
  e2e_version INTEGER,
  version INTEGER NOT NULL DEFAULT 1,
  last_client_write_id TEXT,
  client_updated_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_drafts_user_recency
  ON drafts (workspace_id, user_id, client_updated_at DESC, id DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_drafts_user_scope
  ON drafts (workspace_id, user_id, scope)
  WHERE deleted_at IS NULL;
