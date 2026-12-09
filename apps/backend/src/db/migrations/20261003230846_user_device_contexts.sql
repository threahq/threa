CREATE TABLE IF NOT EXISTS user_device_contexts (
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  layout TEXT NOT NULL,
  os TEXT NOT NULL,
  installed BOOLEAN NOT NULL,
  PRIMARY KEY (workspace_id, user_id)
);
