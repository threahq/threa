CREATE TABLE IF NOT EXISTS shared_docs (
  workspace_id TEXT NOT NULL,
  share_message_id TEXT NOT NULL,
  doc_id TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (workspace_id, share_message_id, doc_id)
);

CREATE INDEX IF NOT EXISTS idx_shared_docs_doc ON shared_docs (workspace_id, doc_id);
