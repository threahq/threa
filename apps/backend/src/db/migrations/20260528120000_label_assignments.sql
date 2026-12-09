CREATE TABLE label_assignments (
  workspace_id TEXT NOT NULL,
  label_id TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (workspace_id, resource_type, resource_id, label_id, user_id)
);

CREATE INDEX idx_label_assignments_resource
  ON label_assignments (workspace_id, resource_type, resource_id, user_id);

CREATE INDEX idx_label_assignments_workspace_user
  ON label_assignments (workspace_id, user_id);

CREATE INDEX idx_label_assignments_label
  ON label_assignments (workspace_id, label_id);
