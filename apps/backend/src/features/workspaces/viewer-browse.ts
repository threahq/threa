import type { QueryConfig } from "pg"
import { WORKSPACE_PERMISSION_SCOPES, WORKSPACE_ROLE_DEFINITIONS, type WorkspacePermissionSlug } from "@threahq/types"
import type { Querier } from "../../db"
import { composeSql, sql } from "../../db"
import { KNOWN_ROLE_SLUGS, USERS_FROM_FRAGMENT } from "./user-repository"

function roleSlugsHolding(scope: WorkspacePermissionSlug): string[] {
  return WORKSPACE_ROLE_DEFINITIONS.filter((role) => role.permissions.includes(scope)).map((role) => role.slug)
}

const BROWSE_ROLE_SLUGS = roleSlugsHolding(WORKSPACE_PERMISSION_SCOPES.WORKSPACE_BROWSE)
const ADMIN_ROLE_SLUGS = roleSlugsHolding(WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN)

function holdsRoleSlugsSql(holdingRoleSlugs: readonly string[]): QueryConfig {
  return composeSql`CASE WHEN wup.role_slugs && ${[...KNOWN_ROLE_SLUGS]}::text[]
    THEN wup.role_slugs && ${holdingRoleSlugs as string[]}::text[]
    ELSE u.role = ANY(${holdingRoleSlugs as string[]}::text[])
  END`
}

function workspaceUsersSql(workspaceId: string, filter: QueryConfig): QueryConfig {
  return composeSql`FROM ${USERS_FROM_FRAGMENT}
    WHERE u.workspace_id = ${workspaceId}
      AND ${filter}`
}

function viewersLackingBrowseSql(workspaceId: string, viewerFilter: QueryConfig): QueryConfig {
  return workspaceUsersSql(workspaceId, composeSql`${viewerFilter} AND NOT (${holdsRoleSlugsSql(BROWSE_ROLE_SLUGS)})`)
}

export function viewerLacksBrowseSql(workspaceId: string, userId: string | QueryConfig): QueryConfig {
  return composeSql`EXISTS (SELECT 1 ${viewersLackingBrowseSql(workspaceId, composeSql`u.id = ${userId}`)})`
}

export function userIdsLackingBrowseSql(workspaceId: string): QueryConfig {
  return composeSql`SELECT u.id ${viewersLackingBrowseSql(workspaceId, sql`TRUE`)}`
}

export function anyUserLacksBrowseSql(workspaceId: string, userIdsSql: QueryConfig): QueryConfig {
  return composeSql`EXISTS (SELECT 1 ${viewersLackingBrowseSql(workspaceId, composeSql`u.id IN (${userIdsSql})`)})`
}

export async function findUserIdsWithoutBrowse(
  db: Querier,
  workspaceId: string,
  userIds: readonly string[]
): Promise<Set<string>> {
  if (userIds.length === 0) return new Set()
  const result = await db.query<{ id: string }>(
    composeSql`SELECT u.id ${viewersLackingBrowseSql(workspaceId, sql`u.id = ANY(${userIds as string[]})`)}`
  )
  return new Set(result.rows.map((row) => row.id))
}

export async function findUserIdsWithAdmin(
  db: Querier,
  workspaceId: string,
  userIds: readonly string[]
): Promise<Set<string>> {
  if (userIds.length === 0) return new Set()
  const result = await db.query<{ id: string }>(
    composeSql`SELECT u.id ${workspaceUsersSql(
      workspaceId,
      composeSql`u.id = ANY(${userIds as string[]}) AND (${holdsRoleSlugsSql(ADMIN_ROLE_SLUGS)})`
    )}`
  )
  return new Set(result.rows.map((row) => row.id))
}
