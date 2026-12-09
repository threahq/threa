CREATE TABLE IF NOT EXISTS doc_editors (
  workspace_id TEXT NOT NULL,
  doc_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  actor_type TEXT NOT NULL,
  last_edited_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (workspace_id, doc_id, actor_id)
);
