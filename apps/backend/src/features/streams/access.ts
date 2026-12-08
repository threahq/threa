import type { QueryConfig } from "pg"
import type { Querier } from "../../db"
import { sql, composeSql } from "../../db"
import { StreamTypes, type Visibility } from "@threahq/types"
import { createStreamAccess, type StreamAccessPolicy } from "@threahq/record"
import {
  PeoplePurposes,
  anyUserLacksBrowseSql,
  findUserIdsWithoutBrowse,
  peopleScopeSql,
  viewerLacksBrowseSql,
} from "../workspaces"
import { StreamRepository, type Stream } from "./repository"

/**
 * `docGrants: false` decides access without the `shared_docs` leg: what a reader reaches through
 * membership and visibility alone. Defaults to true.
 */
export interface StreamAccessOptions {
  docGrants?: boolean
}

// Every member defers its lookup to call time: `./repository` imports this module, so neither it nor
// `../workspaces` has finished evaluating when the policy is bound below.
export const threaStreamAccessPolicy: StreamAccessPolicy<Stream, StreamAccessOptions> = {
  streams: {
    findById: (db, workspaceId, id) => StreamRepository.findById(db, workspaceId, id),
    findByIds: (db, workspaceId, ids) => StreamRepository.findByIds(db, workspaceId, ids),
  },
  viewerLacksOpenReadSql: (workspaceId, userId) => viewerLacksBrowseSql(workspaceId, userId),
  anyUserLacksOpenReadSql: (workspaceId, userIdsSql) => anyUserLacksBrowseSql(workspaceId, userIdsSql),
  findUsersLackingOpenRead: (db, workspaceId, userIds) => findUserIdsWithoutBrowse(db, workspaceId, userIds),
  extraReadLegSql: (workspaceId, userId, streamAlias, options) => {
    if (options?.docGrants === false) return sql`FALSE`
    const stream = sql`${sql.raw(streamAlias)}`
    return composeSql`(${stream}.type = ${StreamTypes.DOC} AND ${docGrantReadableSql(workspaceId, userId, `${streamAlias}.id`)})`
  },
  boundAliases: ["u", "wup", "sd", "sd_m", "sd_s", "sd_root"],
}

export const streamAccess = createStreamAccess(threaStreamAccessPolicy)

export const {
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
} = streamAccess

/** Whether a user reads a doc through its root, by membership or visibility, and not through a share grant alone. */
export async function userReadsDocWithoutGrant(
  db: Querier,
  doc: Pick<Stream, "id" | "rootStreamId">,
  workspaceId: string,
  userId: string
): Promise<boolean> {
  return (await checkStreamAccess(db, doc.rootStreamId ?? doc.id, workspaceId, userId, { docGrants: false })) !== null
}

/**
 * Whether an access scope (an agent's `accessibleStreamIds`) reads a doc without a share grant: the scope
 * already holds grant-reached docs, and only the doc's root says the scope reads it on its own. A top-level
 * doc is its own root, so the scope cannot tell its own reach from a grant's: it fails closed.
 */
export function scopeReadsDocWithoutGrant(
  scope: ReadonlySet<string>,
  doc: Pick<Stream, "id" | "rootStreamId">
): boolean {
  return doc.rootStreamId !== null && scope.has(doc.id) && scope.has(doc.rootStreamId)
}

/**
 * The `shared_docs` leg of doc read access on its own: an undeleted message carrying the doc's chip sits
 * in a stream whose root the user reads. It never flows through another grant. `docIdColumn` is a trusted
 * column reference, never user input; a `QueryConfig` `userId` must not name `sd`, `sd_m`, `sd_s` or
 * `sd_root`, nor the aliases {@link rootReadableConditionSql} binds.
 */
export function docGrantReadableSql(
  workspaceId: string,
  userId: string | QueryConfig,
  docIdColumn: string
): QueryConfig {
  return composeSql`EXISTS (
    SELECT 1
    FROM shared_docs sd
    JOIN messages sd_m ON sd_m.workspace_id = sd.workspace_id AND sd_m.id = sd.share_message_id
      AND sd_m.deleted_at IS NULL
    JOIN streams sd_s ON sd_s.id = sd_m.stream_id AND sd_s.workspace_id = sd.workspace_id
    JOIN streams sd_root ON sd_root.id = COALESCE(sd_s.root_stream_id, sd_s.id)
      AND sd_root.workspace_id = sd.workspace_id
    WHERE sd.workspace_id = ${workspaceId}
      AND ${sql`sd.doc_id = ${sql.raw(docIdColumn)}`}
      AND ${rootReadableConditionSql(workspaceId, userId, "sd_root")}
  )`
}

/** Where a doc moves: under a stream, or to the top level with a visibility and the mover as its only member. */
export type DocMoveDestination = { streamId: string } | { visibility: Visibility; moverId: string }

/**
 * How many users a doc's move takes read access from and gives it to. After the move the doc reads through
 * the destination's root or a share grant, and grants do not move with it.
 */
export async function countDocMoveReaders(
  db: Querier,
  workspaceId: string,
  docId: string,
  destination: DocMoveDestination
): Promise<{ losing: number; gaining: number }> {
  const reader = sql`reader.id`
  const targetId = "streamId" in destination ? destination.streamId : null
  const liftedVisibility = "visibility" in destination ? destination.visibility : null
  // A lifted doc is its own root, so `ids` stands in for that root row: its `visibility` is the doc's to be.
  const readsDestination =
    "streamId" in destination
      ? streamAccessPredicateSql(workspaceId, reader, "ids.target_id", { docGrants: false })
      : composeSql`(${rootReadableWithoutMembershipSql(workspaceId, reader, "ids")} OR reader.id = ${destination.moverId})`
  const result = await db.query<{ losing: number; gaining: number }>(composeSql`
    WITH reach AS (
      SELECT
        ${streamAccessPredicateSql(workspaceId, reader, "ids.doc_id")} AS reads_doc,
        ${readsDestination} AS reads_target,
        ${docGrantReadableSql(workspaceId, reader, "ids.doc_id")} AS granted
      FROM users reader
      CROSS JOIN (
        SELECT ${docId}::text AS doc_id,
          ${targetId}::text AS target_id,
          ${liftedVisibility}::text AS visibility
      ) ids
      WHERE reader.workspace_id = ${workspaceId}
    )
    SELECT
      COUNT(*) FILTER (WHERE reads_doc AND NOT reads_target AND NOT granted)::int AS losing,
      COUNT(*) FILTER (WHERE reads_target AND NOT reads_doc)::int AS gaining
    FROM reach
  `)
  return result.rows[0]!
}

/**
 * True when another workspace reads `roomStreamId`'s room: its root is a copy of another workspace's
 * channel, or this workspace actively shares it. Those readers see only the shared tree, so an agent
 * answering there may read no further. A missing room is false.
 */
export function roomSharedSql(workspaceId: string, roomStreamId: string): QueryConfig {
  return sql`EXISTS (
    SELECT 1
    FROM streams room
    JOIN streams room_root ON room_root.id = COALESCE(room.root_stream_id, room.id)
      AND room_root.workspace_id = room.workspace_id
    WHERE room.workspace_id = ${workspaceId}
      AND room.id = ${roomStreamId}
      AND (
        room_root.origin_workspace_id IS NOT NULL
        OR EXISTS (
          SELECT 1 FROM stream_connections sc
          WHERE sc.workspace_id = room_root.workspace_id AND sc.stream_id = room_root.id
            AND sc.role = 'host' AND sc.state = 'active'
        )
      )
  )`
}

export async function isRoomShared(db: Querier, workspaceId: string, roomStreamId: string): Promise<boolean> {
  const result = await db.query<{ shared: boolean }>(
    composeSql`SELECT ${roomSharedSql(workspaceId, roomStreamId)} AS shared`
  )
  return result.rows[0]?.shared ?? false
}

export type ReaderScope = { streamId: string } | { userIds: readonly string[] }

/**
 * Per source stream, which readers lack access to it: the readers of `scope.streamId`, or the
 * given `scope.userIds`. Both sides run {@link streamAccessPredicateSql}, so thread → root and
 * open-channel readers without a `stream_members` row count. `count` covers every exposed reader;
 * with `sample`, `sampleUserIds` holds up to `sample.size` of them visible to `sample.viewerId`,
 * ordered by name, else it is empty. Sources nobody is exposed to are absent; empty input → empty
 * Map. A missing or cross-workspace source is readable by no one, so it counts every reader; pass
 * distinct ids.
 */
export async function findReadersWithoutAccess(
  db: Querier,
  workspaceId: string,
  scope: ReaderScope,
  sourceStreamIds: readonly string[],
  sample?: { size: number; viewerId: string }
): Promise<Map<string, { count: number; sampleUserIds: string[] }>> {
  if (sourceStreamIds.length === 0) return new Map()
  const reader = sql`reader.id`
  const readerFilter =
    "streamId" in scope
      ? composeSql`EXISTS (
          SELECT 1 FROM streams tgt
          WHERE tgt.workspace_id = ${workspaceId}
            AND tgt.id = ${scope.streamId}
            AND ${streamAccessPredicateSql(workspaceId, reader, "tgt.id")}
        )`
      : composeSql`reader.id = ANY(${scope.userIds as string[]})`
  const visibleSql = sample
    ? composeSql`EXISTS (
        SELECT 1 FROM users u
        WHERE u.workspace_id = ${workspaceId}
          AND u.id = reader.id
          AND ${peopleScopeSql(workspaceId, {
            viewer: { kind: "user", userId: sample.viewerId },
            purpose: PeoplePurposes.VISIBLE,
          })}
      )`
    : sql`FALSE`
  const result = await db.query<{ stream_id: string; count: number; sample_user_ids: string[] }>(composeSql`
    WITH scoped AS (
      SELECT reader.id, reader.name, ${visibleSql} AS visible FROM users reader
      WHERE reader.workspace_id = ${workspaceId} AND ${readerFilter}
    )
    SELECT src.id AS stream_id, COUNT(*)::int AS count,
      COALESCE(
        (array_agg(reader.id ORDER BY reader.name, reader.id) FILTER (WHERE reader.visible))[1:${sample?.size ?? 0}::int],
        '{}'
      ) AS sample_user_ids
    FROM unnest(${sourceStreamIds as string[]}::text[]) AS src(id)
    CROSS JOIN scoped reader
    WHERE NOT ${streamAccessPredicateSql(workspaceId, reader, "src.id")}
    GROUP BY src.id
  `)
  return new Map(result.rows.map((row) => [row.stream_id, { count: row.count, sampleUserIds: row.sample_user_ids }]))
}
