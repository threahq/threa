import type { Querier } from "@threahq/backend-common"

export interface WorkosOrgMembershipRow {
  workos_organization_id: string
  workos_user_id: string
  organization_membership_id: string
  status: string
  role_slugs: string[]
  last_event_id: string | null
  last_event_at: Date
  created_at: Date
  updated_at: Date
}

export interface UpsertMembershipFromEventInput {
  organizationMembershipId: string
  workosOrganizationId: string
  workosUserId: string
  status: string
  roleSlugs: string[]
  eventId: string
  eventCreatedAt: Date
}

export interface UpsertMembershipFromBackfillInput {
  organizationMembershipId: string
  workosOrganizationId: string
  workosUserId: string
  status: string
  roleSlugs: string[]
  observedAt: Date
}

const SELECT_FIELDS = `
  workos_organization_id,
  workos_user_id,
  organization_membership_id,
  status,
  role_slugs,
  last_event_id,
  last_event_at,
  created_at,
  updated_at
`

export const WorkosAuthzRepository = {
  async upsertMembershipFromEvent(
    db: Querier,
    input: UpsertMembershipFromEventInput
  ): Promise<WorkosOrgMembershipRow | null> {
    const result = await db.query<WorkosOrgMembershipRow>(
      `INSERT INTO workos_organization_memberships (
         workos_organization_id,
         workos_user_id,
         organization_membership_id,
         status,
         role_slugs,
         last_event_id,
         last_event_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (workos_organization_id, workos_user_id) DO UPDATE SET
         organization_membership_id = EXCLUDED.organization_membership_id,
         status = EXCLUDED.status,
         role_slugs = EXCLUDED.role_slugs,
         last_event_id = EXCLUDED.last_event_id,
         last_event_at = EXCLUDED.last_event_at,
         updated_at = NOW()
       WHERE workos_organization_memberships.last_event_at < EXCLUDED.last_event_at
       RETURNING ${SELECT_FIELDS}`,
      [
        input.workosOrganizationId,
        input.workosUserId,
        input.organizationMembershipId,
        input.status,
        input.roleSlugs,
        input.eventId,
        input.eventCreatedAt,
      ]
    )
    return result.rows[0] ?? null
  },

  async upsertMembershipFromBackfill(
    db: Querier,
    input: UpsertMembershipFromBackfillInput
  ): Promise<WorkosOrgMembershipRow> {
    const result = await db.query<WorkosOrgMembershipRow>(
      `INSERT INTO workos_organization_memberships (
         workos_organization_id,
         workos_user_id,
         organization_membership_id,
         status,
         role_slugs,
         last_event_id,
         last_event_at
       )
       VALUES ($1, $2, $3, $4, $5, NULL, $6)
       ON CONFLICT (workos_organization_id, workos_user_id) DO UPDATE SET
         organization_membership_id = EXCLUDED.organization_membership_id,
         status = EXCLUDED.status,
         role_slugs = EXCLUDED.role_slugs,
         last_event_id = NULL,
         last_event_at = EXCLUDED.last_event_at,
         updated_at = NOW()
       RETURNING ${SELECT_FIELDS}`,
      [
        input.workosOrganizationId,
        input.workosUserId,
        input.organizationMembershipId,
        input.status,
        input.roleSlugs,
        input.observedAt,
      ]
    )
    return result.rows[0]
  },

  async deleteMembership(
    db: Querier,
    params: { workosOrganizationId: string; workosUserId: string; eventCreatedAt: Date }
  ): Promise<boolean> {
    const result = await db.query(
      `DELETE FROM workos_organization_memberships
       WHERE workos_organization_id = $1
         AND workos_user_id = $2
         AND last_event_at < $3`,
      [params.workosOrganizationId, params.workosUserId, params.eventCreatedAt]
    )
    return (result.rowCount ?? 0) > 0
  },

  async reconcileOrganizationSnapshotReturning(
    db: Querier,
    params: {
      workosOrganizationId: string
      snapshotMembershipIds: string[]
      observedAt: Date
    }
  ): Promise<WorkosOrgMembershipRow[]> {
    const result = await db.query<WorkosOrgMembershipRow>(
      `DELETE FROM workos_organization_memberships
       WHERE workos_organization_id = $1
         AND organization_membership_id <> ALL($2::text[])
         AND last_event_at <= $3
       RETURNING ${SELECT_FIELDS}`,
      [params.workosOrganizationId, params.snapshotMembershipIds, params.observedAt]
    )
    return result.rows
  },

  async listByOrganization(db: Querier, workosOrganizationId: string): Promise<WorkosOrgMembershipRow[]> {
    const result = await db.query<WorkosOrgMembershipRow>(
      `SELECT ${SELECT_FIELDS}
       FROM workos_organization_memberships
       WHERE workos_organization_id = $1
       ORDER BY created_at ASC`,
      [workosOrganizationId]
    )
    return result.rows
  },

  async getByOrgAndUser(
    db: Querier,
    workosOrganizationId: string,
    workosUserId: string
  ): Promise<WorkosOrgMembershipRow | null> {
    const result = await db.query<WorkosOrgMembershipRow>(
      `SELECT ${SELECT_FIELDS}
       FROM workos_organization_memberships
       WHERE workos_organization_id = $1 AND workos_user_id = $2`,
      [workosOrganizationId, workosUserId]
    )
    return result.rows[0] ?? null
  },

  async findWorkspaceCreatorsMissingOwnerRole(db: Querier): Promise<
    Array<{
      workspaceId: string
      workosOrganizationId: string
      createdByWorkosUserId: string
      organizationMembershipId: string | null
      roleSlugs: string[]
    }>
  > {
    const result = await db.query<{
      workspace_id: string
      workos_organization_id: string
      created_by_workos_user_id: string
      organization_membership_id: string | null
      role_slugs: string[] | null
    }>(
      `SELECT wr.id AS workspace_id,
              wr.workos_organization_id,
              wr.created_by_workos_user_id,
              wom.organization_membership_id,
              wom.role_slugs
       FROM workspace_registry wr
       LEFT JOIN workos_organization_memberships wom
         ON wom.workos_organization_id = wr.workos_organization_id
         AND wom.workos_user_id = wr.created_by_workos_user_id
       WHERE wr.workos_organization_id IS NOT NULL
         AND wr.created_by_workos_user_id IS NOT NULL
         AND NOT COALESCE('owner' = ANY(wom.role_slugs), false)
       ORDER BY wr.created_at ASC`
    )
    return result.rows.map((row) => ({
      workspaceId: row.workspace_id,
      workosOrganizationId: row.workos_organization_id,
      createdByWorkosUserId: row.created_by_workos_user_id,
      organizationMembershipId: row.organization_membership_id,
      roleSlugs: row.role_slugs ?? [],
    }))
  },

  async countByRoleExcludingUser(
    db: Querier,
    params: { workosOrganizationId: string; roleSlug: string; excludeWorkosUserId: string }
  ): Promise<number> {
    const result = await db.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM workos_organization_memberships
       WHERE workos_organization_id = $1
         AND workos_user_id <> $2
         AND $3 = ANY(role_slugs)`,
      [params.workosOrganizationId, params.excludeWorkosUserId, params.roleSlug]
    )
    return Number(result.rows[0]?.count ?? 0)
  },
}
