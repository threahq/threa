import { composeSql, type Querier } from "@threahq/backend-common"
import type { MemoryHost } from "@threahq/memory"

export const QueryRepository = {
  /** Every stream in the workspace the user may read, under the host's record access rule (threads through their root). */
  async listReadableStreamIds(
    db: Querier,
    access: MemoryHost["access"],
    workspaceId: string,
    userId: string
  ): Promise<string[]> {
    const result = await db.query<{ id: string }>(composeSql`
      SELECT s.id FROM streams s
      WHERE s.workspace_id = ${workspaceId}
        AND ${access.streamAccessPredicateSql(workspaceId, userId, "s.id")}
    `)
    return result.rows.map((row) => row.id)
  },
}
