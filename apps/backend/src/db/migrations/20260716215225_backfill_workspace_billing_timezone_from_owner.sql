
INSERT INTO workspace_setting_overrides (workspace_id, key, value)
SELECT w.id, 'billingTimezone', to_jsonb(u.timezone)
FROM workspaces w
JOIN users u ON u.id = w.created_by AND u.workspace_id = w.id
WHERE u.timezone IS NOT NULL
  AND u.timezone <> ''
ON CONFLICT (workspace_id, key) DO NOTHING;
