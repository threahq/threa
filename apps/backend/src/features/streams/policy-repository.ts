import { StreamTypes, type ToolPrivacyPolicy } from "@threahq/types"
import type { Querier } from "../../db"
import type { Stream } from "./repository"
import { sql } from "../../db"

export const StreamPoliciesRepository = {
  async getToolPolicy(
    db: Querier,
    workspaceId: string,
    stream: Pick<Stream, "id" | "type" | "rootStreamId">
  ): Promise<ToolPrivacyPolicy> {
    const streamId = stream.type === StreamTypes.THREAD ? (stream.rootStreamId ?? stream.id) : stream.id
    const result = await db.query<{ allowed_tool_categories: string[] }>(sql`
      SELECT allowed_tool_categories
      FROM stream_policies
      WHERE workspace_id = ${workspaceId} AND stream_id = ${streamId}
    `)
    return (result.rows[0]?.allowed_tool_categories as ToolPrivacyPolicy) ?? null
  },

  async setToolPolicy(db: Querier, workspaceId: string, streamId: string, policy: ToolPrivacyPolicy): Promise<void> {
    if (policy === null) {
      await db.query(sql`
        DELETE FROM stream_policies
        WHERE workspace_id = ${workspaceId} AND stream_id = ${streamId}
      `)
      return
    }
    await db.query(sql`
      INSERT INTO stream_policies (stream_id, workspace_id, allowed_tool_categories, updated_at)
      VALUES (${streamId}, ${workspaceId}, ${policy}, NOW())
      ON CONFLICT (workspace_id, stream_id)
      DO UPDATE SET allowed_tool_categories = EXCLUDED.allowed_tool_categories, updated_at = NOW()
    `)
  },
}
