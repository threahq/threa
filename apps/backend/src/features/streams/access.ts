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

export interface StreamAccessOptions {
  docGrants?: boolean
}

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

export async function userReadsDocWithoutGrant(
  db: Querier,
  doc: Pick<Stream, "id" | "rootStreamId">,
  workspaceId: string,
  userId: string
): Promise<boolean> {
  return (await checkStreamAccess(db, doc.rootStreamId ?? doc.id, workspaceId, userId, { docGrants: false })) !== null
}

export function scopeReadsDocWithoutGrant(
  scope: ReadonlySet<string>,
  doc: Pick<Stream, "id" | "rootStreamId">
): boolean {
  return doc.rootStreamId !== null && scope.has(doc.id) && scope.has(doc.rootStreamId)
}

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
    JOIN streams sd_root ON sd_root.id = CASE WHEN sd_s.root_stream_id IS NULL THEN sd_s.id ELSE sd_s.root_stream_id END
      AND sd_root.workspace_id = sd.workspace_id
    WHERE sd.workspace_id = ${workspaceId}
      AND ${sql`sd.doc_id = ${sql.raw(docIdColumn)}`}
      AND ${rootReadableConditionSql(workspaceId, userId, "sd_root")}
  )`
}

export type DocMoveDestination = { streamId: string } | { visibility: Visibility; moverId: string }

export async function countDocMoveReaders(
  db: Querier,
  workspaceId: string,
  docId: string,
  destination: DocMoveDestination
): Promise<{ losing: number; gaining: number }> {
  const reader = sql`reader.id`
  const targetId = "streamId" in destination ? destination.streamId : null
  const liftedVisibility = "visibility" in destination ? destination.visibility : null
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

export function roomSharedSql(workspaceId: string, roomStreamId: string): QueryConfig {
  return sql`EXISTS (
    SELECT 1
    FROM streams room
    JOIN streams room_root ON room_root.id = CASE WHEN room.root_stream_id IS NULL THEN room.id ELSE room.root_stream_id END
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
