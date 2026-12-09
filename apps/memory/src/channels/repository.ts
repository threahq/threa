import { composeSql, sql, type Querier } from "@threahq/backend-common"
import type { MemoryHost } from "@threahq/memory"
import type { MemoryMode, Visibility } from "@threahq/types"
import type { ContainerKind } from "../ingest/repository"

/** A dm or group dm has no name, so it is shown by its members; this many is enough to tell one from another. */
export const MEMBER_NAMES_CAP = 8

export interface Channel {
  id: string
  kind: ContainerKind
  name: string | null
  visibility: Visibility
  external: boolean
  memoryMode: MemoryMode
  memberNames: string[]
}

interface ChannelRow {
  id: string
  kind: ContainerKind
  name: string | null
  visibility: Visibility
  external: boolean
  memory_mode: MemoryMode
  member_names: string[]
}

function columns(workspaceId: string, userId: string) {
  // eslint-disable-next-line threa/stream-members-is-not-access -- membership, not access: member names label a DM or scratchpad
  return sql`
    s.id, r.container_kind AS kind, s.display_name AS name, s.visibility, r.external, s.memory_mode,
    CASE WHEN r.container_kind = 'channel' THEN ARRAY[]::text[] ELSE ARRAY(
      SELECT u.name FROM stream_members m
      JOIN users u ON u.workspace_id = m.workspace_id AND u.id = m.member_id
      JOIN ingest_users iu ON iu.workspace_id = m.workspace_id AND iu.user_id = m.member_id
      WHERE m.workspace_id = ${workspaceId} AND m.stream_id = s.id AND m.member_id <> ${userId}
        AND iu.deactivated_at IS NULL
      ORDER BY u.name, u.id
      LIMIT ${MEMBER_NAMES_CAP}
    ) END AS member_names
  `
}

function toChannel(row: ChannelRow): Channel {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    visibility: row.visibility,
    external: row.external,
    memoryMode: row.memory_mode,
    memberNames: row.member_names,
  }
}

/** Ingested containers, each read under the host's record access rule: a member, or anyone for a public one. */
export const ChannelRepository = {
  async listAccessible(
    db: Querier,
    access: MemoryHost["access"],
    workspaceId: string,
    userId: string
  ): Promise<Channel[]> {
    const result = await db.query<ChannelRow>(composeSql`
      SELECT ${columns(workspaceId, userId)}
      FROM ingest_refs r
      JOIN streams s ON s.workspace_id = r.workspace_id AND s.id = r.record_id
      WHERE r.workspace_id = ${workspaceId} AND r.kind = 'container'
        AND ${access.streamAccessPredicateSql(workspaceId, userId, "s.id")}
      ORDER BY r.container_kind, s.display_name, s.id
    `)
    return result.rows.map(toChannel)
  },

  /** `null` when the container does not exist or the user cannot access it. */
  async setMemoryMode(
    db: Querier,
    access: MemoryHost["access"],
    workspaceId: string,
    userId: string,
    channelId: string,
    memoryMode: MemoryMode
  ): Promise<Channel | null> {
    const result = await db.query<ChannelRow>(composeSql`
      UPDATE streams s SET memory_mode = ${memoryMode}
      FROM ingest_refs r
      WHERE s.workspace_id = ${workspaceId} AND s.id = ${channelId}
        AND r.workspace_id = s.workspace_id AND r.record_id = s.id AND r.kind = 'container'
        AND ${access.streamAccessPredicateSql(workspaceId, userId, "s.id")}
      RETURNING ${columns(workspaceId, userId)}
    `)
    return result.rows[0] ? toChannel(result.rows[0]) : null
  },
}
