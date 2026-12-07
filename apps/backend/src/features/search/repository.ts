import type { Querier } from "../../db"
import { sql, composeSql } from "../../db"
import { DM_PARTICIPANT_COUNT, OPEN_VISIBILITIES, type StreamType } from "@threahq/types"
import { archiveStatusSql, type ArchiveStatus } from "@threahq/record"
import { roomReadableWithoutMembershipSql, roomSharedSql, streamAccessPredicateSql } from "../streams"
import type { AgentAccessSpec } from "../agents"

export interface GetAccessibleStreamsParams {
  workspaceId: string
  userId: string
  userIds?: string[] // Can mix user IDs and persona IDs; prefix distinguishes
  streamTypes?: StreamType[]
  archiveStatus?: ArchiveStatus[] // ["active"] = active only, ["archived"] = archived only, ["active", "archived"] = all
}

function getValidatedUserIntersectionUserIds(userIds: string[]): [string, string] {
  const uniqueUserIds = [...new Set(userIds)]
  if (userIds.length !== DM_PARTICIPANT_COUNT || uniqueUserIds.length !== DM_PARTICIPANT_COUNT) {
    throw new Error(`user_intersection access spec requires exactly ${DM_PARTICIPANT_COUNT} distinct users`)
  }

  return [uniqueUserIds[0]!, uniqueUserIds[1]!]
}

export const SearchRepository = {
  /**
   * Get stream IDs that a user can access, optionally filtered by required participants.
   * Combines access control + participant filtering in ONE query.
   *
   * Access: the effective root (a thread resolves to its root) is readable
   * without membership, or the user is a member of it (INV-62).
   *
   * Participant filtering (AND logic):
   * - If userIds provided, stream must have ALL specified participants
   * - Participants can be users (stream_members) or personas (stream_persona_participants)
   * - Threads carry no member rows (INV-62), so a thread qualifies when its
   *   root stream has all specified participants
   *
   * Archive status:
   * - ["active"] (default) → only non-archived streams
   * - ["archived"] → only archived streams
   * - ["active", "archived"] → all streams
   */
  async getAccessibleStreamsWithMembers(db: Querier, params: GetAccessibleStreamsParams): Promise<string[]> {
    const { workspaceId, userId, userIds, streamTypes, archiveStatus } = params
    const hasParticipantFilter = userIds && userIds.length > 0
    const hasTypeFilter = streamTypes && streamTypes.length > 0

    const archiveCondition = sql`${sql.raw(archiveStatusSql("s", archiveStatus, { archivedIncludesSealed: true }))}`

    if (!hasParticipantFilter) {
      const result = await db.query<{ id: string }>(composeSql`
        SELECT s.id
        FROM streams s
        WHERE s.workspace_id = ${workspaceId}
          AND ${streamAccessPredicateSql(workspaceId, userId, "s.id")}
          AND (${!hasTypeFilter} OR s.type = ANY(${streamTypes ?? []}))
          AND ${archiveCondition}
      `)
      return result.rows.map((r) => r.id)
    }

    // With participant filter: combined query using UNION for users + personas
    const result = await db.query<{ id: string }>(composeSql`
      WITH accessible AS (
        SELECT s.id, s.root_stream_id
        FROM streams s
        WHERE s.workspace_id = ${workspaceId}
          AND ${streamAccessPredicateSql(workspaceId, userId, "s.id")}
          AND (${!hasTypeFilter} OR s.type = ANY(${streamTypes ?? []}))
          AND ${archiveCondition}
      ),
      member_streams AS (
        SELECT stream_id
        FROM (
          SELECT stream_id, member_id
          FROM stream_members
          WHERE workspace_id = ${workspaceId} AND member_id = ANY(${userIds})
          UNION ALL
          SELECT stream_id, persona_id AS member_id
          FROM stream_persona_participants
          WHERE workspace_id = ${workspaceId} AND persona_id = ANY(${userIds})
        ) t
        GROUP BY stream_id
        HAVING COUNT(DISTINCT member_id) = ${userIds.length}
      )
      SELECT DISTINCT a.id
      FROM accessible a
      JOIN member_streams m ON m.stream_id = a.id OR m.stream_id = a.root_stream_id
    `)

    return result.rows.map((r) => r.id)
  },

  /**
   * Get public stream IDs in a workspace.
   * Used by bot access.
   *
   * Openness is the ROOT's visibility (INV-62): threads copy the root's
   * visibility at creation and are never re-synced, so a thread's own row can
   * say "public" long after its root went private — trusting it leaked those
   * threads into agent research and bot scopes. `public` and `guest_public`
   * both count: a bot has no role to lack browse with.
   */
  async getPublicStreams(
    db: Querier,
    workspaceId: string,
    options?: { streamTypes?: StreamType[]; archiveStatus?: ArchiveStatus[] }
  ): Promise<string[]> {
    const hasTypeFilter = options?.streamTypes && options.streamTypes.length > 0
    const archiveCondition = sql.raw(archiveStatusSql("s", options?.archiveStatus, { archivedIncludesSealed: true }))

    const result = await db.query<{ id: string }>(sql`
      SELECT s.id FROM streams s
      JOIN streams root ON root.id = COALESCE(s.root_stream_id, s.id) AND root.workspace_id = s.workspace_id
      WHERE s.workspace_id = ${workspaceId}
        AND root.visibility = ANY(${[...OPEN_VISIBILITIES]})
        AND (${!hasTypeFilter} OR s.type = ANY(${options?.streamTypes ?? []}))
        AND ${archiveCondition}
    `)

    return result.rows.map((r) => r.id)
  },

  /**
   * Get the stream IDs every reader of `roomStreamId`'s room can read: the room's own tree (none
   * when the room has no root row) plus what `roomReadableWithoutMembershipSql` lets through, unless
   * another workspace reads the room (`roomSharedSql`). Used by agent access control: an agent answers to everyone in its room (INV-62: the root's
   * visibility decides).
   */
  async getRoomReadableStreams(db: Querier, workspaceId: string, roomStreamId: string): Promise<string[]> {
    const result = await db.query<{ id: string }>(composeSql`
      SELECT s.id FROM streams s
      JOIN streams root ON root.id = COALESCE(s.root_stream_id, s.id) AND root.workspace_id = s.workspace_id
      WHERE s.workspace_id = ${workspaceId}
        AND (
          root.id = ${roomStreamId}
          OR (NOT ${roomSharedSql(workspaceId, roomStreamId)}
            AND ${roomReadableWithoutMembershipSql(workspaceId, roomStreamId, "root")})
        )
    `)

    return result.rows.map((r) => r.id)
  },

  /**
   * Expand stream IDs to include their thread descendants, scoped to the
   * workspace. Used by the `in:` filter so "in this stream" covers replies
   * living in thread streams under it.
   */
  async expandStreamIdsWithThreads(db: Querier, workspaceId: string, streamIds: string[]): Promise<string[]> {
    if (streamIds.length === 0) {
      return []
    }

    const result = await db.query<{ id: string }>(sql`
      SELECT id FROM streams
      WHERE workspace_id = ${workspaceId}
        AND (id = ANY(${streamIds}) OR root_stream_id = ANY(${streamIds}))
    `)

    return result.rows.map((r) => r.id)
  },

  /**
   * Get accessible streams for an agent based on its access spec.
   *
   * Unlike getAccessibleStreamsWithMembers (which determines what a USER can access),
   * this determines what an AGENT can access based on invocation context.
   *
   * Access specs:
   * - user_full_access: Everything the specified user can access
   * - room_readable: Streams every reader of the room can read
   * - user_intersection: Streams all specified users can access (for DMs)
   *
   * The agent set ignores archive state: archiving blocks writes, never reads.
   */
  async getAccessibleStreamsForAgent(db: Querier, spec: AgentAccessSpec, workspaceId: string): Promise<string[]> {
    switch (spec.type) {
      case "user_full_access":
        return this.getAccessibleStreamsWithMembers(db, {
          workspaceId,
          userId: spec.userId,
          archiveStatus: ["active", "archived"],
        })

      case "room_readable":
        return this.getRoomReadableStreams(db, workspaceId, spec.roomStreamId)

      case "user_intersection": {
        const [firstUserId, secondUserId] = getValidatedUserIntersectionUserIds(spec.userIds)

        const result = await db.query<{ id: string }>(composeSql`
          SELECT s.id
          FROM streams s
          WHERE s.workspace_id = ${workspaceId}
            AND ${streamAccessPredicateSql(workspaceId, firstUserId, "s.id")}
            AND ${streamAccessPredicateSql(workspaceId, secondUserId, "s.id")}
        `)

        return result.rows.map((r) => r.id)
      }
    }
  },
}
