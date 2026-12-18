import { composeSql, type Querier } from "@threahq/backend-common"
import type { MemoryHost } from "@threahq/memory"
import type { StreamType } from "@threahq/types"

export const QueryRepository = {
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
        AND (${rootStreamId}::text IS NULL OR CASE WHEN s.root_stream_id IS NULL THEN s.id ELSE s.root_stream_id END = ${rootStreamId})
        AND ${access.streamAccessPredicateSql(workspaceId, userId, "s.id")}
    `)
    return result.rows.map((row) => row.id)
  },
}
