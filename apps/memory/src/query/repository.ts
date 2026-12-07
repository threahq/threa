import { composeSql, type Querier } from "@threahq/backend-common"
import type { MemoryHost } from "@threahq/memory"
import type { StreamType } from "@threahq/types"

export const QueryRepository = {
  /**
   * Every stream in the workspace the user may read, under the host's record access rule (threads through their root).
   * `streamTypes` keeps only streams of those types; empty or absent keeps every type. `rootStreamId` keeps only that
   * root and the threads under it.
   */
  async listReadableStreamIds(
    db: Querier,
    access: MemoryHost["access"],
    workspaceId: string,
    userId: string,
    filters: { streamTypes?: StreamType[]; rootStreamId?: string } = {}
  ): Promise<string[]> {
    const streamTypes = filters.streamTypes ?? []
    const rootStreamId = filters.rootStreamId ?? null
    const result = await db.query<{ id: string }>(composeSql`
      SELECT s.id FROM streams s
      WHERE s.workspace_id = ${workspaceId}
        AND (${streamTypes.length === 0} OR s.type = ANY(${streamTypes}))
        AND (${rootStreamId}::text IS NULL OR COALESCE(s.root_stream_id, s.id) = ${rootStreamId})
        AND ${access.streamAccessPredicateSql(workspaceId, userId, "s.id")}
    `)
    return result.rows.map((row) => row.id)
  },
}
