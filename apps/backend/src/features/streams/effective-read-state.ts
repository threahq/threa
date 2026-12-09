import type { Querier } from "../../db"
import { sql } from "../../db"
import { ReadStateRepository } from "./read-state-repository"

export interface EffectiveReadState {
  streamId: string
  lastReadEventId: string | null
  lastReadAt: Date | null
}

export async function getEffectiveReadState(
  db: Querier,
  workspaceId: string,
  userId: string,
  streamIds: string[]
): Promise<Map<string, EffectiveReadState>> {
  const rows = await ReadStateRepository.getBatch(db, workspaceId, userId, streamIds)
  const readStateByStream = new Map(rows.map((r) => [r.streamId, r]))

  const effective = new Map<string, EffectiveReadState>()
  for (const streamId of streamIds) {
    const readState = readStateByStream.get(streamId)
    effective.set(streamId, {
      streamId,
      lastReadEventId: readState ? readState.lastReadEventId : null,
      lastReadAt: readState ? readState.lastReadAt : null,
    })
  }
  return effective
}

export async function usersReadThroughEffective(
  db: Querier,
  workspaceId: string,
  streamId: string,
  userIds: string[],
  sequence: bigint
): Promise<Set<string>> {
  if (userIds.length === 0) return new Set()
  const result = await db.query<{ user_id: string }>(sql`
    SELECT rs.user_id
    FROM stream_read_state rs
    JOIN stream_events se
      ON se.id = rs.last_read_event_id AND se.stream_id = rs.stream_id AND se.workspace_id = rs.workspace_id
    WHERE rs.workspace_id = ${workspaceId}
      AND rs.stream_id = ${streamId}
      AND rs.user_id = ANY(${userIds})
      AND se.sequence >= ${sequence.toString()}
  `)
  return new Set(result.rows.map((row) => row.user_id))
}
