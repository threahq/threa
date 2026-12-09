import type { Querier } from "../../db"
import { sql } from "../../db"
import { StreamTypes, type E2eActorKind } from "@threahq/types"

interface E2eStreamActorRow {
  kind: E2eActorKind
  actor_id: string
  key_id: string | null
}

export interface E2eStreamActor {
  kind: E2eActorKind
  actorId: string
  keyId: string | null
}

export const E2E_GRANT_BOOTSTRAP_LIMIT = 50

function mapRow(row: E2eStreamActorRow): E2eStreamActor {
  return { kind: row.kind, actorId: row.actor_id, keyId: row.key_id }
}

export const E2eStreamActorsRepository = {
  async listForStream(db: Querier, workspaceId: string, streamId: string): Promise<E2eStreamActor[]> {
    const result = await db.query<E2eStreamActorRow>(sql`
      SELECT kind, actor_id, key_id
      FROM e2e_stream_actors
      WHERE workspace_id = ${workspaceId} AND stream_id = ${streamId}
      ORDER BY added_at
    `)
    return result.rows.map(mapRow)
  },

  async add(
    db: Querier,
    workspaceId: string,
    streamId: string,
    kind: E2eActorKind,
    actorId: string,
    keyId: string | null
  ): Promise<boolean> {
    const result = await db.query(sql`
      INSERT INTO e2e_stream_actors (workspace_id, stream_id, kind, actor_id, key_id)
      VALUES (${workspaceId}, ${streamId}, ${kind}, ${actorId}, ${keyId})
      ON CONFLICT (workspace_id, stream_id, kind, actor_id) DO NOTHING
    `)
    return (result.rowCount ?? 0) > 0
  },

  async copyToStream(
    db: Querier,
    params: { workspaceId: string; fromStreamId: string; toStreamId: string }
  ): Promise<void> {
    await db.query(sql`
      INSERT INTO e2e_stream_actors (workspace_id, stream_id, kind, actor_id, key_id, added_at)
      SELECT workspace_id, ${params.toStreamId}, kind, actor_id, key_id, added_at
      FROM e2e_stream_actors
      WHERE workspace_id = ${params.workspaceId} AND stream_id = ${params.fromStreamId}
      ON CONFLICT (workspace_id, stream_id, kind, actor_id) DO NOTHING
    `)
  },

  async listSealedRootsForBot(
    db: Querier,
    params: { workspaceId: string; botId: string; limit: number }
  ): Promise<string[]> {
    const result = await db.query<{ stream_id: string }>(sql`
      SELECT a.stream_id
      FROM e2e_stream_actors a
      JOIN streams s ON s.id = a.stream_id AND s.workspace_id = a.workspace_id
      WHERE a.workspace_id = ${params.workspaceId}
        AND a.kind = 'bot'
        AND a.actor_id = ${params.botId}
        AND s.type = ${StreamTypes.SCRATCHPAD}
        AND s.archived_at IS NULL
      ORDER BY a.added_at DESC, a.stream_id DESC
      LIMIT ${params.limit}
    `)
    return result.rows.map((row) => row.stream_id)
  },

  async remove(db: Querier, workspaceId: string, streamId: string, kind: E2eActorKind, actorId: string): Promise<void> {
    await db.query(sql`
      DELETE FROM e2e_stream_actors
      WHERE workspace_id = ${workspaceId} AND stream_id = ${streamId} AND kind = ${kind} AND actor_id = ${actorId}
    `)
  },

  async removeFromStreamTree(
    db: Querier,
    params: { workspaceId: string; rootStreamId: string; kind: E2eActorKind; actorId: string }
  ): Promise<number> {
    const result = await db.query(sql`
      DELETE FROM e2e_stream_actors a
      USING streams s
      WHERE a.workspace_id = ${params.workspaceId}
        AND s.workspace_id = a.workspace_id
        AND s.id = a.stream_id
        AND (s.id = ${params.rootStreamId} OR s.root_stream_id = ${params.rootStreamId})
        AND a.kind = ${params.kind}
        AND a.actor_id = ${params.actorId}
    `)
    return result.rowCount ?? 0
  },
}
