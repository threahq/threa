export const ENDED_MEMBERSHIP_STATUS_SQL = `(SELECT ended.status FROM workspace_user_permissions ended
  WHERE ended.workspace_id = u.workspace_id AND ended.workos_user_id = u.workos_user_id
    AND ended.status IN ('removed', 'inactive'))`
