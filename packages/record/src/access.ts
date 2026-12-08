import type { QueryConfig } from "pg"
import type { Querier } from "@threahq/backend-common"
import { sql, composeSql } from "@threahq/backend-common"
import { Visibilities, type Visibility } from "@threahq/types"

/**
 * Minimal structural shape this helper needs: the stream's id and a
 * (possibly null) `rootStreamId`. Generic so callers with subset types
 * can route through without forcing a full `Stream` instantiation.
 */
export interface AccessResolvable {
  id: string
  workspaceId: string
  rootStreamId: string | null
}

export interface EffectiveAccessStreamFact<T extends AccessResolvable, S extends AccessResolvable> {
  target: T
  root: S
}

/**
 * What a host decides for the access rule. Every SQL fragment is a self-contained boolean expression
 * that rechecks `workspace_id` itself. An alias a fragment binds shadows the same name outside it, so it
 * must differ from the alias it correlates to (the root or stream alias in scope where it is spliced)
 * and from any alias a caller's `QueryConfig` `userId` names.
 */
export interface StreamAccessPolicy<S extends AccessResolvable, O> {
  /** The host's stream rows: `checkStreamAccess` and the effective-root resolvers return these. */
  streams: {
    findById(db: Querier, workspaceId: string, id: string): Promise<S | null>
    findByIds(db: Querier, workspaceId: string, ids: readonly string[]): Promise<S[]>
  }
  /** TRUE when the user is denied the `public` leg, which reads without a `stream_members` row. */
  viewerLacksOpenReadSql(workspaceId: string, userId: string | QueryConfig): QueryConfig
  /** TRUE when any user `userIdsSql` selects (one column of ids) is denied the `public` leg; FALSE for none. */
  anyUserLacksOpenReadSql(workspaceId: string, userIdsSql: QueryConfig): QueryConfig
  /** The ids among `userIds` denied the `public` leg: the TypeScript form of {@link viewerLacksOpenReadSql}. */
  findUsersLackingOpenRead(db: Querier, workspaceId: string, userIds: readonly string[]): Promise<Set<string>>
  /**
   * A read leg beyond the stream's effective root, ORed with it, for the stream aliased `streamAlias`
   * (a trusted alias, never user input). `options` is whatever the caller passed through the rule.
   */
  extraReadLegSql(
    workspaceId: string,
    userId: string | QueryConfig,
    streamAlias: string,
    options: O | undefined
  ): QueryConfig
  /**
   * TRUE when the host withholds the effective root `rootAlias` (a trusted alias), and so every stream under it, from
   * every reader. Denies the per-viewer predicate and room readability without membership, whatever leg would grant
   * them. A host that withholds nothing omits it.
   */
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

/** The thread → root read rule (INV-62), bound once to a host's policy. */
export function createStreamAccess<S extends AccessResolvable, O = never>(policy: StreamAccessPolicy<S, O>) {
  const boundAliases: ReadonlySet<string> = new Set([...RECORD_BOUND_ALIASES, ...policy.boundAliases])

  function withheldRootSql(workspaceId: string, rootAlias: string): QueryConfig {
    return policy.withheldRootSql?.(workspaceId, rootAlias) ?? sql`FALSE`
  }

  /**
   * Resolves the stream whose `visibility` and `stream_members` rows are
   * authoritative for access decisions. Top-level streams are their own
   * authoritative source; threads inherit from their root.
   *
   * Callers that need the effective root row in memory (write authority,
   * effective privacy) route through here. Read access is decided in SQL by
   * {@link streamAccessPredicateSql}, which resolves the same root.
   *
   * Falls back to the input stream when the root row is missing — the
   * FK-less schema (INV-1) means a dangling `root_stream_id` is possible
   * and we shouldn't crash on it. Generic in `T extends AccessResolvable`
   * so the callback returns the same shape it was given (a thread → its
   * root will lose row-level extras the caller wasn't tracking, which is
   * fine — only id/visibility/membership matter for access).
   */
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

  /**
   * Canonical "does this user have access to this stream?" check.
   *
   * Returns the stream when access is granted; `null` otherwise. Handles all
   * four cases a direct `StreamMemberRepository.isMember` check misses:
   *
   * 1. **Workspace boundary** — a stream belonging to another workspace is
   *    treated as inaccessible (INV-8), even when the caller's userId
   *    happens to be a member elsewhere.
   * 2. **Open channels** — `guest_public` channels grant read access to every
   *    workspace user and `public` channels to every user with browse, neither
   *    requiring a `stream_members` row, so membership-only checks would
   *    falsely deny access.
   * 3. **Threads** — threads inherit access from their root stream's
   *    membership/visibility; checking membership on the thread itself is
   *    nearly always wrong.
   * 4. **Doc grants** — a doc is also readable by readers of a stream holding
   *    an undeleted message that carries its chip.
   *
   * Use this from any feature that needs to gate on stream access. Inlining
   * `StreamMemberRepository.isMember` plus visibility logic is a recurring
   * footgun (membership ≠ access) — route everything through here so the
   * four cases above stay consistent (INV-62).
   *
   * Takes a `Querier` so it composes with existing transactions (`withClient`
   * / `withTransaction` blocks) without acquiring an extra connection. The
   * `StreamService.checkAccess` wrapper is a thin `withClient(...)` around
   * this for callers that don't have a Querier in scope.
   */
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

  /**
   * The legs of root readability that need no `stream_members` row: `guest_public` is open to every
   * workspace user, `public` to users with browse. Exported on its own because the catch-up history
   * bound asks the same question. `rootAlias` is a trusted SQL alias, never user input. A `QueryConfig`
   * `userId` correlates to an outer row's user and must not name `u` or `wup`, which the fragment binds.
   */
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

  /**
   * The canonical "is this *already-resolved effective root* readable by the
   * user?" leaf: readable without membership ({@link rootReadableWithoutMembershipSql})
   * OR a `stream_members` row on the root. This is
   * the single rule that both the per-id predicate ({@link streamAccessPredicateSql})
   * and the workspace catch-up CTE (`features/sync/repository.ts`) reduce a
   * stream's effective root down to — extracted so the open-without-membership
   * branch cannot live in one and be silently dropped from the other (catch-up
   * replicating the thread→root leg while omitting the public-root leg is the
   * drift this guards against). The caller resolves the effective root
   * (top-level stream → itself, thread → its root) and passes its alias; this
   * fragment only decides readability of that resolved root.
   *
   * `rootAlias` is injected raw (squid `raw`) because it is a SQL alias reference,
   * not a value — it MUST be a trusted constant supplied by call-site code (e.g.
   * `"eff_root"`), NEVER derived from user input. Built with {@link composeSql} so it
   * carries `$1..$k` placeholders that composeSql renumbers when splicing
   * it into a larger query. A `QueryConfig` `userId` must not name `u`, `wup` or
   * `stream_members`, which the fragment binds.
   */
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

  /**
   * Canonical SQL predicate for the "thread → root" stream-access rule
   * (INV-62), as a reusable `EXISTS` fragment correlated to a stream-id
   * column, and the single source of truth for stream read access
   * (`checkStreamAccess` and `listAccessibleStreamIds` run it). The effective
   * root is resolved with `COALESCE(root_stream_id, id)` (a top-level stream is
   * its own root, a thread defers to its root; a thread whose root row is
   * missing finds no join and is denied), then {@link rootReadableConditionSql}
   * decides readability — the same leaf the catch-up CTE applies, so the two
   * cannot drift.
   *
   * A doc is also readable through a `shared_docs` grant: an undeleted message
   * carrying its chip sits in a stream whose root passes the same leaf. That leg
   * is not recursive (a grant never flows through another grant), and the
   * catch-up CTE does not apply it. `options.docGrants: false` drops the leg.
   *
   * The returned `QueryConfig` is spliced into a larger query via
   * {@link composeSql} (squid's own `sql` tag cannot nest fragments — it would
   * parametrize the whole object). Any row source can gate on stream access by
   * dropping this into its WHERE:
   *
   * ```ts
   * composeSql`... WHERE ${streamAccessPredicateSql(ws, user, "a.stream_id")}`
   * ```
   *
   * `streamIdColumn` is injected raw (squid `raw`) because it is a SQL column
   * reference, not a value — so it MUST be a trusted constant column ref
   * supplied by call-site code (e.g. `"a.stream_id"`, `"s.id"`), NEVER derived
   * from user input. The fragment is fully self-contained: it re-checks the
   * workspace boundary inside the EXISTS, so it is correct even when the outer
   * query does not otherwise constrain the stream's workspace.
   *
   * `userId` is an id, or a `QueryConfig` column reference correlating the
   * predicate to an outer row's user. It must not name an alias the fragment
   * binds (`u`, `wup`, `stream_members`, `eff_s`, `eff_root`, `sd`, `sd_m`, `sd_s`,
   * `sd_root`), or it matches the fragment's own row.
   */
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
    JOIN streams eff_root ON eff_root.id = COALESCE(eff_s.root_stream_id, eff_s.id)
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

  /**
   * True when no reader of `roomStreamId`'s room lacks browse: the room's root is not `guest_public`
   * (whose readers include every workspace user, so it is taken to hold a guest without looking) and
   * none of its members lacks browse. A missing room has no root to vet, so it is false.
   */
  function roomReadersAllBrowseSql(workspaceId: string, roomStreamId: string | QueryConfig): QueryConfig {
    return composeSql`EXISTS (
    SELECT 1
    FROM streams room
    JOIN streams room_root ON room_root.id = COALESCE(room.root_stream_id, room.id)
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

  /**
   * Room-uniform readability for a payload delivered to everyone in `roomStreamId`'s room: a reader
   * of the room's root is any member of it, plus every workspace user when it is `guest_public`.
   * `guest_public` content is readable by all of them; `public` content only when no reader lacks
   * browse ({@link roomReadersAllBrowseSql}), so a `guest_public` or missing room lets only
   * `guest_public` through. `rootAlias` is a trusted SQL alias for the content's effective root,
   * never user input.
   */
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

  /**
   * Room-uniform readability: the subset of candidate stream ids in the workspace that every reader
   * of the room can read — the room stream itself, plus candidates whose effective root (thread →
   * root via `COALESCE(root_stream_id, id)`) passes {@link roomReadableWithoutMembershipSql}. No
   * viewer: a per-user membership grant is meaningless for a payload delivered to everyone in the
   * room. The room root's own members still decide whether `public` content passes.
   *
   * Empty input → empty Set; missing/cross-workspace ids are silently dropped.
   */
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
    JOIN streams root ON root.id = COALESCE(s.root_stream_id, s.id) AND root.workspace_id = s.workspace_id
    WHERE s.workspace_id = ${workspaceId}
      AND s.id = ANY(${candidateStreamIds as string[]})
      AND (s.id = ${roomStreamId} OR ${roomReadableWithoutMembershipSql(workspaceId, roomStreamId, "root")})
  `)
    return new Set(result.rows.map((r) => r.id))
  }

  /**
   * Batched equivalent of {@link checkStreamAccess}. Given a candidate set
   * of stream ids in a workspace, returns the subset the viewer can read.
   *
   * Routes through {@link streamAccessPredicateSql} so the access rule
   * (thread → root, doc grants) has exactly one definition shared with the
   * cross-cutting features (search, attachments) that filter many stream ids
   * at once without an N+1.
   *
   * Empty input → empty Set; missing/cross-workspace ids are silently dropped
   * exactly like the per-id helper returning `null`.
   */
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

  /** Which of `userIds` (workspace users) can read `streamId`, by the same predicate as {@link checkStreamAccess}. */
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

  /**
   * Which of `userIds` read a stream of this `visibility` without a `stream_members` row, for gates
   * that decide in TypeScript. The SQL form of the same rule is {@link rootReadableWithoutMembershipSql}.
   * Pass the effective root's visibility; an unknown value reads for no one.
   */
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
