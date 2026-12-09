
INSERT INTO label_members (label_id, user_id, workspace_id, joined_at)
SELECT id, creator_user_id, workspace_id, created_at
FROM labels
WHERE archived_at IS NULL
ON CONFLICT (label_id, user_id) DO NOTHING;
