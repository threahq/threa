import type { QueryConfig } from "pg"
import type { Querier } from "@threahq/backend-common"
import { sql, composeSql } from "@threahq/backend-common"
import { Visibilities, type Visibility } from "@threahq/types"

export interface AccessResolvable {
  id: string
  workspaceId: string
  rootStreamId: string | null
}

export interface EffectiveAccessStreamFact<T extends AccessResolvable, S extends AccessResolvable> {
  target: T
  root: S
}

export interface StreamAccessPolicy<S extends AccessResolvable, O> {
  streams: {
    findById(db: Querier, workspaceId: string, id: string): Promise<S | null>
    findByIds(db: Querier, workspaceId: string, ids: readonly string[]): Promise<S[]>
  }
  viewerLacksOpenReadSql(workspaceId: string, userId: string | QueryConfig): QueryConfig
  anyUserLacksOpenReadSql(workspaceId: string, userIdsSql: QueryConfig): QueryConfig
  findUsersLackingOpenRead(db: Querier, workspaceId: string, userIds: readonly string[]): Promise<Set<string>>
  extraReadLegSql(
    workspaceId: string,
    userId: string | QueryConfig,
    streamAlias: string,
    options: O | undefined
  ): QueryConfig
  withheldRootSql?(workspaceId: string, rootAlias: string): QueryConfig
  boundAliases: readonly string[]
}

const RECORD_BOUND_ALIASES = ["stream_members", "eff_s", "eff_root"] as const

function assertUserIdCorrelatesOutside(userId: string | QueryConfig, boundAliases: ReadonlySet<string>): void {
  if (typeof userId === "string") return
  for (const [, alias] of userId.text.matchAll(/([A-Za-z_][A-Za-z0-9_]*)\s*\./g)) {
    if (boundAliases.has(alias)) {
      throw new Error(`A correlated userId must not name "${alias}", an alias the stream access fragment binds`)
    }
  }
}

export type StreamAccess<S extends AccessResolvable, O> = ReturnType<typeof createStreamAccess<S, O>>

export function createStreamAccess<S extends AccessResolvable, O = never>(policy: StreamAccessPolicy<S, O>) {
  const boundAliases: ReadonlySet<string> = new Set([...RECORD_BOUND_ALIASES, ...policy.boundAliases])

  function withheldRootSql(workspaceId: string, rootAlias: string): QueryConfig {
    return policy.withheldRootSql?.(workspaceId, rootAlias) ?? sql`FALSE`
  }

  async function resolveEffectiveAccessStream<T extends AccessResolvable>(db: Querier, stream: T): Promise<T | S> {
    if (!stream.rootStreamId) return stream
    const root = await policy.streams.findById(db, stream.workspaceId, stream.rootStreamId)
    return root ?? stream
  }

  async function resolveEffectiveAccessStreams<T extends AccessResolvable>(
    db: Querier,
    workspaceId: string,
    streams: readonly T[]
  ): Promise<EffectiveAccessStreamFact<T, S>[]> {
    if (streams.length === 0) return []
    const rootIds = [...new Set(streams.map((stream) => stream.rootStreamId ?? stream.id))]
    const roots = await policy.streams.findByIds(db, workspaceId, rootIds)
    const rootsById = new Map(roots.map((root) => [root.id, root]))

    return streams.flatMap((target) => {
      if (target.workspaceId !== workspaceId) return []
      const root = rootsById.get(target.rootStreamId ?? target.id)
      return root ? [{ target, root }] : []
    })
  }

  async function checkStreamAccess(
    db: Querier,
    streamId: string,
    workspaceId: string,
    userId: string,
    options?: O
  ): Promise<S | null> {
    const stream = await policy.streams.findById(db, workspaceId, streamId)
    if (!stream) return null
    const accessible = await listAccessibleStreamIds(db, workspaceId, userId, [stream.id], options)
    return accessible.has(stream.id) ? stream : null
  }

  function rootReadableWithoutMembershipSql(
    workspaceId: string,
    userId: string | QueryConfig,
    rootAlias: string
  ): QueryConfig {
    assertUserIdCorrelatesOutside(userId, boundAliases)
    const root = sql`${sql.raw(rootAlias)}`
    return composeSql`(
    ${root}.visibility = ${Visibilities.GUEST_PUBLIC}
    OR (${root}.visibility = ${Visibilities.PUBLIC} AND NOT ${policy.viewerLacksOpenReadSql(workspaceId, userId)})
  )`
  }

  function rootReadableConditionSql(workspaceId: string, userId: string | QueryConfig, rootAlias: string): QueryConfig {
    const root = sql`${sql.raw(rootAlias)}`
    return composeSql`(
    ${rootReadableWithoutMembershipSql(workspaceId, userId, rootAlias)}
    OR EXISTS (
      SELECT 1 FROM stream_members
      WHERE workspace_id = ${workspaceId} AND stream_id = ${root}.id AND member_id = ${userId}
    )
  )`
  }

  function streamAccessPredicateSql(
    workspaceId: string,
    userId: string | QueryConfig,
    streamIdColumn: string,
    options?: O
  ): QueryConfig {
    const extraReadLegSql = policy.extraReadLegSql(workspaceId, userId, "eff_s", options)
    return composeSql`EXISTS (
    SELECT 1
    FROM streams eff_s
    JOIN streams eff_root ON eff_root.id = CASE WHEN eff_s.root_stream_id IS NULL THEN eff_s.id ELSE eff_s.root_stream_id END
      AND eff_root.workspace_id = eff_s.workspace_id
    WHERE ${sql`eff_s.id = ${sql.raw(streamIdColumn)}`}
      AND eff_s.workspace_id = ${workspaceId}
      AND eff_root.workspace_id = ${workspaceId}
      AND NOT ${withheldRootSql(workspaceId, "eff_root")}
      AND (
        ${rootReadableConditionSql(workspaceId, userId, "eff_root")}
        OR ${extraReadLegSql}
      )
  )`
  }

  function roomReadersAllBrowseSql(workspaceId: string, roomStreamId: string | QueryConfig): QueryConfig {
    return composeSql`EXISTS (
    SELECT 1
    FROM streams room
    JOIN streams room_root ON room_root.id = CASE WHEN room.root_stream_id IS NULL THEN room.id ELSE room.root_stream_id END
      AND room_root.workspace_id = room.workspace_id
    WHERE room.workspace_id = ${workspaceId}
      AND room.id = ${roomStreamId}
      AND room_root.visibility <> ${Visibilities.GUEST_PUBLIC}
      AND NOT ${policy.anyUserLacksOpenReadSql(
        workspaceId,
        sql`SELECT rm.member_id FROM stream_members rm WHERE rm.workspace_id = ${workspaceId} AND rm.stream_id = room_root.id`
      )}
  )`
  }

  function roomReadableWithoutMembershipSql(
    workspaceId: string,
    roomStreamId: string | QueryConfig,
    rootAlias: string
  ): QueryConfig {
    const root = sql`${sql.raw(rootAlias)}`
    return composeSql`(
    NOT ${withheldRootSql(workspaceId, rootAlias)}
    AND (
      ${root}.visibility = ${Visibilities.GUEST_PUBLIC}
      OR (${root}.visibility = ${Visibilities.PUBLIC} AND ${roomReadersAllBrowseSql(workspaceId, roomStreamId)})
    )
  )`
  }

  async function listRoomReadableStreamIds(
    db: Querier,
    workspaceId: string,
    roomStreamId: string,
    candidateStreamIds: readonly string[]
  ): Promise<Set<string>> {
    if (candidateStreamIds.length === 0) return new Set()
    const result = await db.query<{ id: string }>(composeSql`
    SELECT s.id
    FROM streams s
    JOIN streams root ON root.id = CASE WHEN s.root_stream_id IS NULL THEN s.id ELSE s.root_stream_id END AND root.workspace_id = s.workspace_id
    WHERE s.workspace_id = ${workspaceId}
      AND s.id = ANY(${candidateStreamIds as string[]})
      AND (s.id = ${roomStreamId} OR ${roomReadableWithoutMembershipSql(workspaceId, roomStreamId, "root")})
  `)
    return new Set(result.rows.map((r) => r.id))
  }

  async function listAccessibleStreamIds(
    db: Querier,
    workspaceId: string,
    userId: string,
    candidateStreamIds: readonly string[],
    options?: O
  ): Promise<Set<string>> {
    if (candidateStreamIds.length === 0) return new Set()
    const result = await db.query<{ id: string }>(composeSql`
    SELECT s.id
    FROM streams s
    WHERE s.workspace_id = ${workspaceId}
      AND s.id = ANY(${candidateStreamIds as string[]})
      AND ${streamAccessPredicateSql(workspaceId, userId, "s.id", options)}
  `)
    return new Set(result.rows.map((r) => r.id))
  }

  async function listUsersWithStreamAccess(
    db: Querier,
    workspaceId: string,
    streamId: string,
    userIds: readonly string[]
  ): Promise<Set<string>> {
    if (userIds.length === 0) return new Set()
    const result = await db.query<{ id: string }>(composeSql`
    SELECT reader.id
    FROM users reader
    CROSS JOIN (SELECT ${streamId}::text AS id) target
    WHERE reader.workspace_id = ${workspaceId}
      AND reader.id = ANY(${userIds as string[]})
      AND ${streamAccessPredicateSql(workspaceId, sql`reader.id`, "target.id")}
  `)
    return new Set(result.rows.map((r) => r.id))
  }

  async function usersReadingWithoutMembership(
    db: Querier,
    workspaceId: string,
    visibility: Visibility,
    userIds: readonly string[]
  ): Promise<Set<string>> {
    switch (visibility) {
      case Visibilities.GUEST_PUBLIC:
        return new Set(userIds)
      case Visibilities.PUBLIC: {
        const lacking = await policy.findUsersLackingOpenRead(db, workspaceId, userIds)
        return new Set(userIds.filter((userId) => !lacking.has(userId)))
      }
      default:
        return new Set()
    }
  }

  return {
    resolveEffectiveAccessStream,
    resolveEffectiveAccessStreams,
    checkStreamAccess,
    rootReadableWithoutMembershipSql,
    rootReadableConditionSql,
    streamAccessPredicateSql,
    roomReadersAllBrowseSql,
    roomReadableWithoutMembershipSql,
    listRoomReadableStreamIds,
    listAccessibleStreamIds,
    listUsersWithStreamAccess,
    usersReadingWithoutMembership,
    anyUserLacksOpenReadSql: policy.anyUserLacksOpenReadSql,
  }
}
